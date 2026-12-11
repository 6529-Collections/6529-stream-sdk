// SPDX-License-Identifier: Apache-2.0
import { getAbiItem, isAddressEqual, zeroAddress, type Address, type Client } from "viem";
import { readContract } from "viem/actions";

import { DENOMINATOR, ZERO_HASH } from "../constants.js";
import { StreamSdkError } from "../errors.js";
import { splitLedgerAbi } from "../generated/abis/SplitLedger.js";
import { stream6529Abi } from "../generated/abis/Stream6529.js";
import { assertInstanceChain, type StreamInstance } from "../instance.js";
import type { Payee } from "../types.js";
import { scanEvents, type LogScanOptions } from "./chain.js";
import { readSplit, type Split, type WorkRef } from "./work.js";

/**
 * The payee list of a work's royalty vault: the work's seller vault takes everything but the
 * network's share, and the network's fee recipient takes that share, both as fixed payees in
 * address order.
 *
 * With a fee share of zero there is no royalty vault: royalties go straight to the seller
 * vault.
 *
 * Contract:
 * [`Splits.royaltyPayees`](https://github.com/6529-Collections/6529-stream/blob/75eb69772d29c743aee15b0f1cc39ea689613da1/src/economics/Splits.sol).
 */
export function royaltyPayees(seller: Address, feeRecipient: Address, feeShare: number): Payee[] {
  const sellerPayee: Payee = { artistId: 0n, account: seller, share: DENOMINATOR - feeShare };
  const feePayee: Payee = { artistId: 0n, account: feeRecipient, share: feeShare };
  return BigInt(seller) < BigInt(feeRecipient) ? [sellerPayee, feePayee] : [feePayee, sellerPayee];
}

const WALLET_CREATED = /*#__PURE__*/ getAbiItem({ abi: splitLedgerAbi, name: "WalletCreated" });

/**
 * A vault (split wallet) by its address: its payees, and what each has released and can
 * release now in ETH.
 *
 * The payee list is not stored on chain; it is read from the event the ledger emitted when the
 * vault was created, and checked: the list must derive this address. Returns null for a vault
 * nobody has created yet (ETH sent to its address is still held for it; build its payee list
 * from the work's item and use `readSplit`).
 *
 * Contract: the `WalletCreated` event and `walletFor`, `releasable`, `released` of
 * [`SplitLedger`](https://github.com/6529-Collections/6529-stream/blob/75eb69772d29c743aee15b0f1cc39ea689613da1/src/economics/SplitLedger.sol).
 */
export async function readVault(client: Client, instance: StreamInstance, wallet: Address, options: LogScanOptions = {}): Promise<Split | null> {
  await assertInstanceChain(client, instance);
  const created = await scanEvents(client, instance, { address: instance.addresses.splitLedger, event: WALLET_CREATED, args: { wallet } }, options);
  const log = created[0];
  if (!log) return null;
  if (log.args.salt !== ZERO_HASH) throw new StreamSdkError("MISMATCH", `Vault ${wallet} was created with a salt this release does not handle.`);
  const split = await readSplit(client, instance, log.args.payees);
  if (!isAddressEqual(split.wallet, wallet)) {
    throw new StreamSdkError("MISMATCH", `The payee list in the WalletCreated event does not derive vault ${wallet}.`);
  }
  return split;
}

/** Where a work's royalties go, and what waits there. */
export interface RoyaltyVault {
  /** The address marketplaces pay royalties to (`royaltyInfo`). */
  readonly receiver: Address;
  /**
   * The royalty vault's payees: the work's seller vault and the network's fee recipient. Null
   * when the receiver is the seller vault itself (no network share), or was never created.
   */
  readonly split: Split | null;
  /** The seller vault among the payees, with what can be moved on to it now. */
  readonly sellerShare: Split["payees"][number] | null;
}

/**
 * The royalty vault of a work. Royalties are not paid to the seller vault: they go to a second
 * vault that splits them between the network and the seller vault.
 *
 * Anyone can move the seller vault's part on (`collectRoyalties`), and the work's payees then
 * take their shares from the seller vault as they do for sale proceeds (`releaseFromVault`).
 *
 * Contract:
 * [`Stream6529.workOf`](https://github.com/6529-Collections/6529-stream/blob/75eb69772d29c743aee15b0f1cc39ea689613da1/src/core/StreamBase.sol)
 * (`royaltyReceiver`), and `readVault`.
 */
export async function readRoyaltyVault(client: Client, instance: StreamInstance, ref: WorkRef, options: LogScanOptions = {}): Promise<RoyaltyVault> {
  await assertInstanceChain(client, instance);
  const work = await readContract(client, { address: ref.token ?? instance.addresses.stream, abi: stream6529Abi, functionName: "workOf", args: [ref.tokenId] });
  const receiver = work.royaltyReceiver;
  if (isAddressEqual(receiver, zeroAddress)) return { receiver, split: null, sellerShare: null };
  const split = await readVault(client, instance, receiver, options);
  // In a royalty vault both payees are fixed addresses, and the one that is itself a vault of the ledger is the seller vault.
  let sellerShare: Split["payees"][number] | null = null;
  if (split?.payees.length === 2 && split.payees.every((payee) => payee.artistId === 0n)) {
    for (const payee of split.payees) {
      const isVault = await readContract(client, { address: instance.addresses.splitLedger, abi: splitLedgerAbi, functionName: "isWallet", args: [payee.listed.account] });
      if (isVault) sellerShare = payee;
    }
  }
  return { receiver, split: sellerShare ? split : null, sellerShare };
}
