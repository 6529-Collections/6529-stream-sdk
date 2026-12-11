// SPDX-License-Identifier: Apache-2.0
import type {
  Abi,
  Address,
  Chain,
  Client,
  ContractFunctionArgs,
  ContractFunctionName,
  Hex,
  Transaction,
  TransactionReceipt,
  TypedDataDefinition,
} from "viem";
import { encodeFunctionData, isAddressEqual } from "viem";
import { getChainId, signTypedData, simulateContract, waitForTransactionReceipt, writeContract } from "viem/actions";

import { NoAccountError, StreamSdkError, TransactionReplacedError, WrongChainError } from "../errors.js";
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
   * exactly this request from `request.account` on chain `request.chainId`, and check both
   * itself as it sends. The action asks the wallet client for its chain once more immediately
   * before it hands the request over, but cannot see what the sender does with it.
   *
   * The action waits for the receipt on the public client and fails if the transaction
   * reverted, was cancelled or was replaced by a different one. An error thrown here ends the
   * action.
   */
  readonly sendTransaction?: (request: StreamTxRequest) => Promise<Hex>;
  /**
   * Signs one typed-data message in place of the wallet client and answers the signature: a
   * new one from the wallet, or one the site kept for this same message. The action uses
   * what it gets; check a kept signature first (`isSignedBy`).
   */
  readonly signTypedData?: (request: StreamSignRequest) => Promise<Hex>;
  /**
   * Told of every transaction of an action as soon as the wallet or `sendTransaction` answers
   * its hash, before the action waits for the receipt. A site that records the hash here still
   * has it when the wait fails or the page closes.
   *
   * It is told, not asked: the action does not wait for it, and an error it throws is ignored,
   * so that a failed record cannot stop the wait for a transaction already sent. A listener
   * that is async is not waited for either, and a promise of it that rejects is ignored the
   * same way.
   */
  readonly onTransactionSubmitted?: (submitted: { readonly hash: Hex; readonly request: StreamTxRequest }) => void | Promise<void>;
}

/** A transaction that was sent, mined and succeeded. */
export interface Sent {
  /** The hash of the transaction that was mined: the one `receipt` belongs to. */
  readonly hash: Hex;
  readonly receipt: TransactionReceipt;
  /**
   * The hash the wallet or `sendTransaction` answered when the transaction was sent. It is
   * `hash`, unless the wallet's user raised the fee while the transaction was pending: the
   * same call was then mined under a new hash, and this is the old one.
   */
  readonly submittedHash: Hex;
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
  await assertWalletChain(clients, instance.chainId);
  return account;
}

/** Asks the wallet which chain it is on now, and refuses any chain but `chainId`. */
async function assertWalletChain(clients: StreamClients, chainId: number): Promise<void> {
  const walletChain = await getChainId(clients.wallet);
  if (walletChain !== chainId) throw new WrongChainError(chainId, walletChain);
}

/** Whether two transactions make the same call: the same destination, value and calldata. Fees and gas may differ. */
function sameCall(a: Transaction, b: Transaction): boolean {
  const sameTo = a.to && b.to ? isAddressEqual(a.to, b.to) : a.to === b.to;
  return sameTo && a.value === b.value && a.input.toLowerCase() === b.input.toLowerCase();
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
 *
 * The wait follows a transaction that the wallet's user replaced while it was pending. The
 * same call at a higher fee counts as the transaction sent: `hash` is then the mined hash and
 * `submittedHash` the one first answered. Any other replacement, a cancellation included,
 * throws a `TransactionReplacedError` with both hashes, because the call did not run.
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
  const described = txRequest(instance, account.address, call as unknown as Parameters<typeof txRequest>[2]);
  let submittedHash: Hex;
  if (clients.sendTransaction) {
    // A site's own sender gets the request as it is. The simulation took time, so the wallet
    // is asked for its chain again here, immediately before the hand-over.
    await assertWalletChain(clients, instance.chainId);
    submittedHash = await clients.sendTransaction(described);
  } else {
    // Naming the chain makes viem check the wallet's chain once more as it sends, so a switch
    // between the check above and the send is refused too.
    submittedHash = await writeContract(clients.wallet, { ...request, account, chain: chainOf(clients, instance) } as never);
  }
  try {
    // An async listener answers a promise. Nobody waits for it, and its rejection is handled
    // here, so that it is no unhandled rejection of the site's process.
    void Promise.resolve(clients.onTransactionSubmitted?.({ hash: submittedHash, request: described })).catch(() => undefined);
  } catch {
    // The transaction is sent: a listener that fails must not leave it unwatched.
  }
  // viem resolves the wait with the receipt of whatever was mined with this sender and nonce,
  // and says through `onReplaced` when that is not the transaction waited for.
  let replacement: { readonly replacedTransaction: Transaction; readonly transaction: Transaction } | undefined;
  const receipt = await waitForTransactionReceipt(clients.public, {
    hash: submittedHash,
    onReplaced: (response) => {
      replacement = response;
    },
  });
  const replaced = replacement as { readonly replacedTransaction: Transaction; readonly transaction: Transaction } | undefined;
  // The comparison is made here: an older viem calls a replacement "repriced" without comparing the calldata.
  if (replaced && !sameCall(replaced.replacedTransaction, replaced.transaction)) {
    const mined = replaced.transaction;
    const cancelled = mined.to !== null && isAddressEqual(mined.from, mined.to) && mined.value === 0n && mined.input === "0x";
    throw new TransactionReplacedError(submittedHash, mined.hash, cancelled ? "cancelled" : "replaced");
  }
  const hash = receipt.transactionHash;
  if (receipt.status !== "success") {
    throw new StreamSdkError("TRANSACTION_REVERTED", `Transaction ${hash} was mined but reverted.`);
  }
  return { hash, receipt, submittedHash };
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

/**
 * Asks the wallet to sign an EIP-712 message as its account.
 *
 * The wallet is asked for its chain immediately before, and the message is not handed over
 * unless that chain is the one the message's domain names. An action checks the chain when it
 * starts, then reads; the wallet can change network in between.
 */
export async function sign(clients: StreamClients, typedData: TypedDataDefinition): Promise<Hex> {
  const account = clients.wallet.account;
  if (!account) throw new NoAccountError();
  const chainId = typedData.domain?.chainId;
  if (chainId !== undefined) await assertWalletChain(clients, Number(chainId));
  if (clients.signTypedData) {
    return clients.signTypedData({ chainId: chainId === undefined ? 0 : Number(chainId), account: account.address, typedData });
  }
  return signTypedData(clients.wallet, { ...typedData, account });
}
