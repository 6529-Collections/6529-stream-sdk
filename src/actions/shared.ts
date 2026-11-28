// SPDX-License-Identifier: Apache-2.0
import type {
  Abi,
  Address,
  Client,
  ContractFunctionArgs,
  ContractFunctionName,
  Hex,
  TransactionReceipt,
  TypedDataDefinition,
} from "viem";
import { getChainId, signTypedData, simulateContract, waitForTransactionReceipt, writeContract } from "viem/actions";

import { NoAccountError, StreamSdkError, WrongChainError } from "../errors.js";
import { assertInstanceChain, type StreamInstance } from "../instance.js";

/**
 * The two viem clients an action uses. They may be the same object (a wallet client extended
 * with public actions).
 */
export interface StreamClients {
  /** Reads the chain, simulates each call before it is sent, and waits for receipts. */
  readonly public: Client;
  /** Signs and sends. It must have an account: the wallet that acts. */
  readonly wallet: Client;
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
  if (clients.wallet !== clients.public) {
    const walletChain = await getChainId(clients.wallet);
    if (walletChain !== instance.chainId) throw new WrongChainError(instance.chainId, walletChain);
  }
  return account;
}

type Writes = "nonpayable" | "payable";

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
  const hash = await writeContract(clients.wallet, { ...request, account, chain: clients.wallet.chain ?? null } as never);
  const receipt = await waitForTransactionReceipt(clients.public, { hash });
  if (receipt.status !== "success") {
    throw new StreamSdkError("TRANSACTION_REVERTED", `Transaction ${hash} was mined but reverted.`);
  }
  return { hash, receipt };
}

/** Asks the wallet to sign an EIP-712 message as its account. */
export async function sign(clients: StreamClients, typedData: TypedDataDefinition): Promise<Hex> {
  const account = clients.wallet.account;
  if (!account) throw new NoAccountError();
  return signTypedData(clients.wallet, { ...typedData, account });
}
