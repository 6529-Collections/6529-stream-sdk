// SPDX-License-Identifier: Apache-2.0
import type {
  Abi,
  Address,
  Chain,
  Client,
  ContractFunctionArgs,
  ContractFunctionName,
  Hex,
  TransactionReceipt,
  TypedDataDefinition,
} from "viem";
import { encodeFunctionData } from "viem";
import { getChainId, signTypedData, simulateContract, waitForTransactionReceipt, writeContract } from "viem/actions";

import { NoAccountError, StreamSdkError, WrongChainError } from "../errors.js";
import { assertInstanceChain, contractAt, type StreamInstance } from "../instance.js";

/**
 * One transaction an action is about to send, complete: where it goes, its calldata and
 * value, and the call it encodes. It was simulated as `account` immediately before, and did not
 * revert.
 */
export interface StreamTxRequest {
  readonly chainId: number;
  /** The wallet that must send it. */
  readonly account: Address;
  readonly to: Address;
  /** The contract's name in the deployment record (`EnglishAuction`, ...), or null for an address outside it (an artist's own token contract). */
  readonly contract: string | null;
  readonly data: Hex;
  readonly value: bigint;
  readonly abi: Abi;
  readonly functionName: string;
  readonly args: readonly unknown[];
}

/** One EIP-712 message an action is about to ask the wallet to sign. */
export interface StreamSignRequest {
  readonly chainId: number;
  /** The wallet that must sign it. */
  readonly account: Address;
  readonly typedData: TypedDataDefinition;
}

/**
 * The two viem clients an action uses. They may be the same object (a wallet client extended
 * with public actions).
 *
 * A site with its own way of sending and signing (a step runner, a transaction status line,
 * signatures it keeps across a page reload) gives `sendTransaction` and `signTypedData`.
 * Every action then hands each transaction and each message to them, complete, in the order
 * it would have sent and signed them itself, and does everything else as before: the chain
 * check, the reads, the simulation before each send, the wait for the receipt.
 */
export interface StreamClients {
  /** Reads the chain, simulates each call before it is sent, and waits for receipts. */
  readonly public: Client;
  /** Signs and sends. It must have an account: the wallet that acts. */
  readonly wallet: Client;
  /**
   * Sends one transaction in place of the wallet client and answers its hash. It must send
   * exactly this request from `request.account`; the action waits for the receipt on the
   * public client and fails if the transaction reverted. An error thrown here ends the action.
   */
  readonly sendTransaction?: (request: StreamTxRequest) => Promise<Hex>;
  /**
   * Signs one typed-data message in place of the wallet client and answers the signature: a
   * new one from the wallet, or one the site kept for this same message. The action uses
   * what it gets; check a kept signature first (`isSignedBy`).
   */
  readonly signTypedData?: (request: StreamSignRequest) => Promise<Hex>;
}

/** A transaction that was sent, mined and succeeded. */
export interface Sent {
  readonly hash: Hex;
  readonly receipt: TransactionReceipt;
}

/** The address of the wallet client's account. */
export function accountOf(clients: StreamClients): Address {
  const account = clients.wallet.account;
  if (!account) throw new NoAccountError();
  return account.address;
}

/**
 * Checks both clients are on the instance's chain. The wallet is asked every time, never from
 * memory: a browser wallet can switch network between two steps.
 */
export async function assertReady(clients: StreamClients, instance: StreamInstance): Promise<Address> {
  const account = accountOf(clients);
  await assertInstanceChain(clients.public, instance);
  const walletChain = await getChainId(clients.wallet);
  if (walletChain !== instance.chainId) throw new WrongChainError(instance.chainId, walletChain);
  return account;
}

type Writes = "nonpayable" | "payable";

/** The instance's chain for viem: the wallet client's own if it is that chain, else a bare one with the right ID. */
function chainOf(clients: StreamClients, instance: StreamInstance): Chain {
  const own = clients.wallet.chain;
  if (own?.id === instance.chainId) return own;
  return {
    id: instance.chainId,
    name: instance.name,
    nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
    rpcUrls: { default: { http: [] } },
  };
}

/**
 * Simulates a contract call as the wallet's account, sends it, waits for it to be mined and
 * checks that it succeeded. A call that would revert is never sent: the simulation throws
 * first, with the contract's own error.
 */
export async function send<const TAbi extends Abi, TName extends ContractFunctionName<TAbi, Writes>>(
  clients: StreamClients,
  instance: StreamInstance,
  call: {
    readonly address: Address;
    readonly abi: TAbi;
    readonly functionName: TName;
    readonly args: ContractFunctionArgs<TAbi, Writes, TName>;
    readonly value?: bigint;
  }
): Promise<Sent> {
  const account = clients.wallet.account;
  if (!account) throw new NoAccountError();
  await assertReady(clients, instance);
  // viem cannot narrow a generic ABI inside a wrapper; the call was type-checked where it was built.
  const simulate = simulateContract as unknown as (client: Client, parameters: Record<string, unknown>) => Promise<{ request: Record<string, unknown> }>;
  const { request } = await simulate(clients.public, {
    address: call.address,
    abi: call.abi,
    functionName: call.functionName,
    args: call.args,
    account,
    ...(call.value === undefined ? {} : { value: call.value }),
  });
  // Naming the chain makes viem check the wallet's chain once more as it sends, so a switch
  // between the check above and the send is refused too.
  const hash = clients.sendTransaction
    ? await clients.sendTransaction(txRequest(instance, account.address, call as unknown as Parameters<typeof txRequest>[2]))
    : await writeContract(clients.wallet, { ...request, account, chain: chainOf(clients, instance) } as never);
  const receipt = await waitForTransactionReceipt(clients.public, { hash });
  if (receipt.status !== "success") {
    throw new StreamSdkError("TRANSACTION_REVERTED", `Transaction ${hash} was mined but reverted.`);
  }
  return { hash, receipt };
}

/**
 * A contract call as a complete transaction request: the calldata encoded from the ABI, the
 * value, and the contract's record name.
 *
 * What `StreamClients.sendTransaction` receives for every send of an action; also for a site
 * that builds a call of its own and wants the same shape.
 */
export function txRequest(
  instance: StreamInstance,
  account: Address,
  call: { readonly address: Address; readonly abi: Abi; readonly functionName: string; readonly args?: readonly unknown[]; readonly value?: bigint }
): StreamTxRequest {
  const args = call.args ?? [];
  return {
    chainId: instance.chainId,
    account,
    to: call.address,
    contract: contractAt(instance, call.address)?.name ?? null,
    data: encodeFunctionData({ abi: call.abi, functionName: call.functionName, args }),
    value: call.value ?? 0n,
    abi: call.abi,
    functionName: call.functionName,
    args,
  };
}

/** Asks the wallet to sign an EIP-712 message as its account. */
export async function sign(clients: StreamClients, typedData: TypedDataDefinition): Promise<Hex> {
  const account = clients.wallet.account;
  if (!account) throw new NoAccountError();
  if (clients.signTypedData) {
    const chainId = typedData.domain?.chainId;
    return clients.signTypedData({ chainId: chainId === undefined ? 0 : Number(chainId), account: account.address, typedData });
  }
  return signTypedData(clients.wallet, { ...typedData, account });
}
