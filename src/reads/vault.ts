// SPDX-License-Identifier: Apache-2.0
import { getAbiItem, isAddressEqual, zeroAddress, type Address, type Client, type Hex } from "viem";
import { readContract } from "viem/actions";

import { DENOMINATOR } from "../constants.js";
import { StreamSdkError } from "../errors.js";
import { splitLedgerAbi } from "../generated/abis/SplitLedger.js";
import { stream6529Abi } from "../generated/abis/Stream6529.js";
import { streamTermsAbi } from "../generated/abis/StreamTerms.js";
import { vaultAddress } from "../hashing/vault.js";
import { assertInstanceChain, type StreamInstance } from "../instance.js";
import type { Payee } from "../types.js";
import { scanEvents, type LogScanOptions } from "./chain.js";
import { royaltyVaultOf, vaultOf } from "./vaultParts.js";
import { readSplit, type Split, type SplitPayee, type WorkRef } from "./work.js";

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
 * This is the vault at the work's royalty receiver now. When the network lowers its share of a
 * work's royalties, the receiver moves to a new vault, and what the vault before it holds
 * stays there: `readEarlierRoyaltyVaults` lists those vaults.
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

const FEE_SHARE_LOWERED = /*#__PURE__*/ getAbiItem({ abi: streamTermsAbi, name: "FeeShareLowered" });
const WORK_MINTED = /*#__PURE__*/ getAbiItem({ abi: stream6529Abi, name: "WorkMinted" });

/** A royalty vault a work had before the network lowered its share of the work's royalties. */
export interface EarlierRoyaltyVault {
  /**
   * The vault's address: the work's royalty receiver until the lowering. Royalties paid before
   * the lowering and not collected wait here, and so does anything still paid to this address
   * after it.
   */
  readonly receiver: Address;
  /** The network's share of what this vault receives, out of 100,000. */
  readonly feeShare: number;
  /** The lowering that replaced this vault. */
  readonly loweredTo: {
    /** The network's share after it, out of 100,000. */
    readonly feeShare: number;
    /** The royalty receiver it set. At a share of zero that is the work's seller vault itself. */
    readonly receiver: Address;
    readonly blockNumber: bigint;
    readonly transactionHash: Hex;
  };
  /**
   * The vault's two payees, the work's seller vault and the network's fee vault, with what
   * each can release now in ETH. `split.created` is false for a vault nobody has created.
   */
  readonly split: Split;
  /** The seller vault among the payees, with what can be moved on to it now. */
  readonly sellerShare: SplitPayee;
}

/**
 * The royalty vaults a work had before the network lowered its share of the work's royalties,
 * oldest first. Empty for a work whose share was never lowered.
 *
 * `StreamTerms.lowerFeeShare` moves a work's royalty receiver to a new vault. Royalties paid
 * before that and not collected stay in the vault before it. `readRoyaltyVault` reads the
 * current receiver only, and `collectRoyalties` collects from it unless an earlier vault is
 * named. Each vault here comes with what its payees can release now in ETH. To move the seller
 * vault's part on, pass the vault's `receiver` to `collectRoyalties` as `vault`.
 *
 * Every earlier vault is listed, also one with nothing to release in ETH. Such a vault can
 * hold another asset, which this read does not look for.
 *
 * No event carries the payees of these vaults. They are built here from three facts: the
 * seller vault the mint recorded, the ledger's network fee vault, and the share before each
 * lowering. A list is answered only when it derives the address the chain names for that
 * vault: the mint's royalty receiver for the first, and the receiver the lowering before it
 * set for each later one.
 *
 * Only lowerings logged by the instance's terms module are found, and only those made for the
 * work's own token. An edition whose receiver was lowered on its editions contract is not
 * covered.
 *
 * Contract: the `FeeShareLowered` event of
 * [`StreamTerms`](https://github.com/6529-Collections/6529-stream/blob/75eb69772d29c743aee15b0f1cc39ea689613da1/src/terms/StreamTerms.sol),
 * the `WorkMinted` event of
 * [`Stream6529`](https://github.com/6529-Collections/6529-stream/blob/75eb69772d29c743aee15b0f1cc39ea689613da1/src/core/StreamBase.sol),
 * [`SplitLedger.network`](https://github.com/6529-Collections/6529-stream/blob/75eb69772d29c743aee15b0f1cc39ea689613da1/src/economics/SplitLedger.sol)
 * and `readSplit`.
 *
 * @throws StreamSdkError `MISMATCH` when the mint and the lowerings do not derive the vaults'
 * addresses, or the token has no mint event.
 */
export async function readEarlierRoyaltyVaults(client: Client, instance: StreamInstance, ref: WorkRef, options: LogScanOptions = {}): Promise<EarlierRoyaltyVault[]> {
  await assertInstanceChain(client, instance);
  const token = ref.token ?? instance.addresses.stream;
  const lowerings = await scanEvents(client, instance, { address: instance.addresses.streamTerms, event: FEE_SHARE_LOWERED, args: { token, tokenId: ref.tokenId } }, options);
  if (lowerings.length === 0) return [];
  const [mints, network] = await Promise.all([
    scanEvents(client, instance, { address: token, event: WORK_MINTED, args: { tokenId: ref.tokenId } }, options),
    readContract(client, { address: instance.addresses.splitLedger, abi: splitLedgerAbi, functionName: "network" }),
  ]);
  const mint = mints[0];
  if (!mint) throw new StreamSdkError("MISMATCH", `Token ${ref.tokenId} of ${token} has FeeShareLowered events and no WorkMinted event.`);
  const { seller } = mint.args.facts;
  const mismatch = (index: number, why: string) =>
    new StreamSdkError("MISMATCH", `The royalty vault of token ${ref.tokenId} of ${token} before lowering ${index + 1} of its fee share cannot be rebuilt: ${why}.`);
  // The receiver the chain names before each lowering: the mint's, then the one the lowering before it set.
  let named = mint.args.facts.royaltyReceiver;
  const earlier: { readonly payees: Payee[]; readonly lowering: (typeof lowerings)[number] }[] = [];
  for (const [index, lowering] of lowerings.entries()) {
    const { previous } = lowering.args;
    // The terms module lowers only a share that has a vault of two payees.
    if (previous <= 0 || previous >= DENOMINATOR || isAddressEqual(seller, zeroAddress) || isAddressEqual(seller, network)) {
      throw mismatch(index, `a share of ${previous} for seller vault ${seller} and fee vault ${network} gives no payee list`);
    }
    const payees = royaltyPayees(seller, network, previous);
    const wallet = vaultAddress(instance, payees);
    if (!isAddressEqual(wallet, named)) {
      throw mismatch(index, `seller vault ${seller}, fee vault ${network} and a share of ${previous} derive ${wallet}, and the chain names ${named}`);
    }
    earlier.push({ payees, lowering });
    named = lowering.args.receiver;
  }
  return Promise.all(
    earlier.map(async ({ payees, lowering }): Promise<EarlierRoyaltyVault> => {
      const split = await readSplit(client, instance, payees);
      const sellerShare = split.payees.find((payee) => isAddressEqual(payee.listed.account, seller));
      if (!sellerShare) throw new Error("a royalty vault's payee list names the seller vault");
      return {
        receiver: split.wallet,
        feeShare: lowering.args.previous,
        loweredTo: { feeShare: lowering.args.share, receiver: lowering.args.receiver, blockNumber: lowering.blockNumber, transactionHash: lowering.transactionHash },
        split,
        sellerShare,
      };
    })
  );
}
