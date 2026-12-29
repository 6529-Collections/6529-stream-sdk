// SPDX-License-Identifier: Apache-2.0
import { getAbiItem, isAddressEqual, zeroAddress, type Address, type Client, type Hex } from "viem";
import { readContract } from "viem/actions";

import { EDITION_STATUS } from "../constants.js";
import { independentStreamRegistryAbi } from "../generated/abis/IndependentStreamRegistry.js";
import { uniformEditionAuctionAbi } from "../generated/abis/UniformEditionAuction.js";
import { saleId as saleIdOf } from "../hashing/ids.js";
import { assertInstanceChain, type StreamInstance } from "../instance.js";
import { orOnRevert, scanEvents, type LogScanOptions } from "./chain.js";
import type { WorkRef } from "./work.js";

/** Where the editions of a 1/1 contract are sold. */
export interface EditionVenue {
  /** The edition auction contract: curated or Independent. Both answer the same ABI. */
  readonly auction: Address;
  /** The ERC-1155 editions contract. An edition's ID is its master's token ID. */
  readonly editions: Address;
}

/**
 * The editions contract and the edition auction of a 1/1 contract: the instance's own pair
 * for `Stream6529`, or the creator's listed editions contract and the Independent edition
 * auction. Returns null for a creator's contract with no editions contract listed.
 *
 * Contract: [`IndependentStreamRegistry.listingOf`](https://github.com/6529-Collections/6529-stream/blob/83b9ac91545f678439ea8d25f875c5c0e4d6936e/src/independent/IndependentStreamRegistry.sol).
 */
export async function readEditionVenue(client: Client, instance: StreamInstance, token?: Address): Promise<EditionVenue | null> {
  await assertInstanceChain(client, instance);
  if (token === undefined || isAddressEqual(token, instance.addresses.stream)) {
    return { auction: instance.addresses.editionAuction, editions: instance.addresses.streamEditions };
  }
  const listing = await readContract(client, {
    address: instance.addresses.independentRegistry,
    abi: independentStreamRegistryAbi,
    functionName: "listingOf",
    args: [token],
  });
  if (isAddressEqual(listing.partner, zeroAddress)) return null;
  return { auction: instance.addresses.independentEditionAuction, editions: listing.partner };
}

/** The status of an edition sale. */
export type EditionStatus = "notOpened" | "open" | "closed" | "settling" | "settled" | "void" | "unknown";

const STATUS_NAMES: Record<number, EditionStatus> = {
  [EDITION_STATUS.NONE]: "notOpened",
  [EDITION_STATUS.OPEN]: "open",
  [EDITION_STATUS.CLOSED]: "closed",
  [EDITION_STATUS.SETTLING]: "settling",
  [EDITION_STATUS.SETTLED]: "settled",
  [EDITION_STATUS.VOID]: "void",
};

/** The result of an edition sale: how many copies exist and their one price. */
export interface EditionClearing {
  /** Copies sold. */
  readonly count: bigint;
  /** The price step every winner pays, and its price in wei. */
  readonly step: number;
  readonly price: bigint;
  readonly revenue: bigint;
  readonly networkFee: bigint;
  /** True when bids at the clearing step are only partly filled, in the order they were placed. */
  readonly rationed: boolean;
}

/** The edition sale of a master work. */
export interface EditionSale extends EditionVenue {
  readonly saleId: bigint;
  /** The master's token ID, which is also the edition's ID. */
  readonly editionId: bigint;
  readonly status: EditionStatus;
  readonly statusCode: number;
  /** The creator's cap on the count; 0 for no cap. */
  readonly maxCount: number;
  /** The price ladder: `ladder[step]` is the price of one copy at that step, in wei. */
  readonly ladder: readonly bigint[];
  /** Units bid at each step from `lowStep` upward. */
  readonly lowStep: number;
  readonly unitsByStep: readonly bigint[];
  readonly bidCount: number;
  readonly liveUnits: number;
  /** The network's share of the revenue, out of 100,000. */
  readonly feeShare: number;
  readonly seller: Address;
  /** Seconds of the soft close: a bid inside it moves the end. */
  readonly softWindow: number;
  /** Unix seconds: the 1/1's end, the edition's close, its end with extensions, and the last possible end. */
  readonly oneOfOneEnd: bigint;
  readonly closeAt: bigint;
  readonly endTime: bigint;
  readonly backstop: bigint;
  /** The contract's own answer to "are bids taken now". Use this, not the clock. */
  readonly biddingOpen: boolean;
  /** The result if bidding closed now, or the final result once settled; null with no bids. */
  readonly clearing: EditionClearing | null;
  /** True when anyone can void a sale that can no longer settle (`abandon`). */
  readonly abandonable: boolean;
  /** The contract's pause: it stops new sales only. */
  readonly contractPaused: boolean;
}

/**
 * The edition sale of a master work: status, ladder, bids per step, end times and the result
 * so far. Returns null when the 1/1 contract has no editions contract. A sale nobody opened
 * yet comes back with status `"notOpened"`.
 *
 * Contract: [`UniformEditionAuction.auction`, `endTimes`, `clearing`, `ladder`, `stepTotals`, `abandonable`, `paused`](https://github.com/6529-Collections/6529-stream/blob/83b9ac91545f678439ea8d25f875c5c0e4d6936e/src/sales/UniformEditionAuctionLens.sol)
 * (the auction forwards its read functions to its lens; call them on the auction's address).
 */
export async function readEditionSale(client: Client, instance: StreamInstance, ref: WorkRef): Promise<EditionSale | null> {
  const venue = await readEditionVenue(client, instance, ref.token);
  if (!venue) return null;
  const id = saleIdOf(venue.editions, ref.tokenId);
  const auction = { address: venue.auction, abi: uniformEditionAuctionAbi } as const;
  const [sale, contractPaused] = await Promise.all([
    // The lens reverts with UnknownAuction for a sale nobody opened. Only that error says so.
    orOnRevert(readContract(client, { ...auction, functionName: "auction", args: [id] }), null, "UnknownAuction"),
    readContract(client, { ...auction, functionName: "paused" }),
  ]);
  if (!sale || sale.status === EDITION_STATUS.NONE) {
    return {
      ...venue,
      saleId: id,
      editionId: ref.tokenId,
      status: "notOpened",
      statusCode: EDITION_STATUS.NONE,
      maxCount: 0,
      ladder: [],
      lowStep: 0,
      unitsByStep: [],
      bidCount: 0,
      liveUnits: 0,
      feeShare: 0,
      seller: zeroAddress,
      softWindow: 0,
      oneOfOneEnd: 0n,
      closeAt: 0n,
      endTime: 0n,
      backstop: 0n,
      biddingOpen: false,
      clearing: null,
      abandonable: false,
      contractPaused,
    };
  }
  const [endTimes, clearing, ladder, totals, abandonable] = await Promise.all([
    readContract(client, { ...auction, functionName: "endTimes", args: [id] }),
    // The sale is open, so `clearing` answers: all zero with no bids, and for a void sale.
    readContract(client, { ...auction, functionName: "clearing", args: [id] }),
    readContract(client, { ...auction, functionName: "ladder", args: [id] }),
    readContract(client, { ...auction, functionName: "stepTotals", args: [id] }),
    readContract(client, { ...auction, functionName: "abandonable", args: [id] }),
  ]);
  return {
    ...venue,
    saleId: id,
    editionId: ref.tokenId,
    status: STATUS_NAMES[sale.status] ?? "unknown",
    statusCode: sale.status,
    maxCount: sale.maxCount,
    ladder,
    lowStep: Number(totals[0]),
    unitsByStep: totals[1],
    bidCount: sale.bidCount,
    liveUnits: sale.liveUnits,
    feeShare: sale.feeShare,
    seller: sale.seller,
    softWindow: sale.terms.softWindow,
    oneOfOneEnd: endTimes.oneOfOneEnd,
    closeAt: endTimes.closeAt,
    endTime: endTimes.endTime,
    backstop: endTimes.backstop,
    biddingOpen: endTimes.biddingOpen,
    clearing:
      clearing.count > 0n
        ? {
            count: clearing.count,
            step: Number(clearing.step),
            price: clearing.price,
            revenue: clearing.revenue,
            networkFee: clearing.networkFee,
            rationed: clearing.rationed,
          }
        : null,
    abandonable: abandonable[0],
    contractPaused,
  };
}

/** One edition bid and what it wins. */
export interface EditionBid {
  readonly bidId: bigint;
  readonly bidder: Address;
  readonly step: number;
  readonly quantity: number;
  /** Units won, the price each, and the refund, at the result as it stands; final once `isFinal`. */
  readonly unitsWon: bigint;
  readonly price: bigint;
  readonly refund: bigint;
  readonly isFinal: boolean;
}

/**
 * One edition bid and its outcome. Returns null once the bid was claimed (the contract
 * deletes it) or if it never existed.
 *
 * Contract: [`UniformEditionAuction.bidOf`, `bidOutcome`](https://github.com/6529-Collections/6529-stream/blob/83b9ac91545f678439ea8d25f875c5c0e4d6936e/src/sales/UniformEditionAuctionLens.sol).
 */
export async function readEditionBid(
  client: Client,
  instance: StreamInstance,
  venue: Pick<EditionVenue, "auction">,
  editionSaleId: bigint,
  bidId: bigint
): Promise<EditionBid | null> {
  await assertInstanceChain(client, instance);
  const auction = { address: venue.auction, abi: uniformEditionAuctionAbi } as const;
  // The lens reverts with UnknownBid for a bid that was claimed or never placed. Only that error says so.
  const bid = await orOnRevert(readContract(client, { ...auction, functionName: "bidOf", args: [editionSaleId, bidId] }), null, "UnknownBid");
  if (!bid || isAddressEqual(bid.bidder, zeroAddress)) return null;
  const outcome = await readContract(client, { ...auction, functionName: "bidOutcome", args: [editionSaleId, bidId] });
  return {
    bidId,
    bidder: bid.bidder,
    step: bid.step,
    quantity: bid.quantity,
    unitsWon: outcome.unitsWon,
    price: outcome.price,
    refund: outcome.refund,
    isFinal: outcome.isFinal,
  };
}

const BID_PLACED = /*#__PURE__*/ getAbiItem({ abi: uniformEditionAuctionAbi, name: "BidPlaced" });
const BID_RAISED = /*#__PURE__*/ getAbiItem({ abi: uniformEditionAuctionAbi, name: "BidRaised" });
const BID_CLAIMED = /*#__PURE__*/ getAbiItem({ abi: uniformEditionAuctionAbi, name: "BidClaimed" });

/** An edition bid as its events tell it. */
export interface EditionBidRecord {
  readonly bidId: bigint;
  readonly bidder: Address;
  /** The step now: where it was placed, or where it was last raised to. */
  readonly step: number;
  readonly quantity: number;
  /** Set once claimed: the units won and the ETH returned. */
  readonly claimed: { readonly unitsWon: bigint; readonly refund: bigint; readonly to: Address } | null;
  readonly transactionHash: Hex;
}

/**
 * Every bid of an edition sale, from its events, optionally only one bidder's. Use it to find
 * a wallet's bid IDs for `claimEditionBid`.
 *
 * Contract: the `BidPlaced`, `BidRaised` and `BidClaimed` events of [`UniformEditionAuction`](https://github.com/6529-Collections/6529-stream/blob/83b9ac91545f678439ea8d25f875c5c0e4d6936e/src/sales/UniformEditionAuction.sol).
 */
export async function readEditionBids(
  client: Client,
  instance: StreamInstance,
  venue: Pick<EditionVenue, "auction">,
  editionSaleId: bigint,
  options: LogScanOptions & { readonly bidder?: Address } = {}
): Promise<EditionBidRecord[]> {
  await assertInstanceChain(client, instance);
  const args = { saleId: editionSaleId };
  const [placed, raised, claimed] = await Promise.all([
    scanEvents(client, instance, { address: venue.auction, event: BID_PLACED, args }, options),
    scanEvents(client, instance, { address: venue.auction, event: BID_RAISED, args }, options),
    scanEvents(client, instance, { address: venue.auction, event: BID_CLAIMED, args }, options),
  ]);
  const raisedTo = new Map(raised.map((log) => [log.args.bidId, Number(log.args.toStep)]));
  const claims = new Map(claimed.map((log) => [log.args.bidId, log.args]));
  return placed
    .filter((log) => options.bidder === undefined || isAddressEqual(log.args.bidder, options.bidder))
    .map((log) => {
      const claim = claims.get(log.args.bidId);
      return {
        bidId: log.args.bidId,
        bidder: log.args.bidder,
        step: raisedTo.get(log.args.bidId) ?? Number(log.args.step),
        quantity: Number(log.args.quantity),
        claimed: claim ? { unitsWon: claim.unitsWon, refund: claim.refund, to: claim.to } : null,
        transactionHash: log.transactionHash,
      };
    });
}
