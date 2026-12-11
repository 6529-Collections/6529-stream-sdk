// SPDX-License-Identifier: Apache-2.0
import type { Address, Client } from "viem";
import { readContract } from "viem/actions";

import { DENOMINATOR } from "../constants.js";
import { stream6529Abi } from "../generated/abis/Stream6529.js";
import { assertInstanceChain, type StreamInstance } from "../instance.js";
import type { Payee } from "../types.js";
import type { LogScanOptions } from "./chain.js";
import { royaltyVaultOf, vaultOf } from "./vaultParts.js";
import type { Split, WorkRef } from "./work.js";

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

/**
 * A vault (split wallet) by its address: its payees, and what each has released and can
 * release now in ETH.
 *
 * The payee list is not stored on chain; it is read from the event the ledger emitted when the
 * vault was created, and checked: the list must derive this address. Returns null for a vault
 * nobody has created yet (ETH sent to its address is still held for it; build its payee list
 * from the work's item and use `readSplit`).
 *
 * A sale started on the auction itself leaves both of a work's vaults in that state
 * (`startCuratedSale` with `firstBid`). `readRoyaltyVault` finds the payees of such a royalty
 * vault, and `createVault` creates a vault from its payee list.
 *
 * Contract: the `WalletCreated` event and `walletFor`, `releasable`, `released` of
 * [`SplitLedger`](https://github.com/6529-Collections/6529-stream/blob/75eb69772d29c743aee15b0f1cc39ea689613da1/src/economics/SplitLedger.sol).
 */
export async function readVault(client: Client, instance: StreamInstance, wallet: Address, options: LogScanOptions = {}): Promise<Split | null> {
  await assertInstanceChain(client, instance);
  return vaultOf(client, instance, wallet, options);
}

/** Where a work's royalties go, and what waits there. */
export interface RoyaltyVault {
  /** The address marketplaces pay royalties to (`royaltyInfo`). */
  readonly receiver: Address;
  /**
   * The royalty vault's payees: the work's seller vault and the network's fee recipient.
   * `split.created` is false for a vault nobody has created yet.
   *
   * Null when the receiver is the seller vault itself (no network share), and when the payees
   * of a vault nobody has created cannot be rebuilt from the work's sale.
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
 * The payees of a vault the ledger has created come from its `WalletCreated` event. A sale
 * started on the auction itself creates no vault (`startCuratedSale` with `firstBid`), and no
 * event names the payees. They are then rebuilt from the work's sale: the seller vault and the
 * network's share the auction keeps, and the network's fee recipient.
 *
 * A rebuilt list is answered only when it derives the receiver's address. The share is the one
 * the auction keeps, and the fee recipients tried are the ledger's and the product's current
 * one. When neither list derives the address, `split` is null.
 *
 * Contract:
 * [`Stream6529.workOf`](https://github.com/6529-Collections/6529-stream/blob/75eb69772d29c743aee15b0f1cc39ea689613da1/src/core/StreamBase.sol)
 * (`royaltyReceiver`), and `readVault`. For a vault nobody has created:
 * [`EnglishAuction.auction`](https://github.com/6529-Collections/6529-stream/blob/75eb69772d29c743aee15b0f1cc39ea689613da1/src/sales/EnglishAuction.sol),
 * [`SplitLedger.network`](https://github.com/6529-Collections/6529-stream/blob/75eb69772d29c743aee15b0f1cc39ea689613da1/src/economics/SplitLedger.sol)
 * and
 * [`EconomicsResolver.networkFeeRecipient`](https://github.com/6529-Collections/6529-stream/blob/75eb69772d29c743aee15b0f1cc39ea689613da1/src/economics/EconomicsResolver.sol).
 */
export async function readRoyaltyVault(client: Client, instance: StreamInstance, ref: WorkRef, options: LogScanOptions = {}): Promise<RoyaltyVault> {
  await assertInstanceChain(client, instance);
  const token = ref.token ?? instance.addresses.stream;
  const work = await readContract(client, { address: token, abi: stream6529Abi, functionName: "workOf", args: [ref.tokenId] });
  return royaltyVaultOf(client, instance, { token, tokenId: ref.tokenId, receiver: work.royaltyReceiver }, options);
}
