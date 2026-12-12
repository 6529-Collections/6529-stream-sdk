// SPDX-License-Identifier: Apache-2.0
import { getAbiItem, isAddressEqual, zeroAddress, type Address, type Client, type Hex } from "viem";
import { readContract } from "viem/actions";

import { AUCTION_STATE, CURRENCY_ETH } from "../constants.js";
import { assetAllowlistAbi } from "../generated/abis/AssetAllowlist.js";
import { englishAuctionAbi } from "../generated/abis/EnglishAuction.js";
import { uniformEditionAuctionAbi } from "../generated/abis/UniformEditionAuction.js";
import { saleId as saleIdOf } from "../hashing/ids.js";
import { assertInstanceChain, type StreamInstance } from "../instance.js";
import { orOnRevert, scanEvents, type LogScanOptions } from "./chain.js";
import type { WorkRef } from "./work.js";

/** The state of a 1/1's sale. */
export type SaleState = "none" | "active" | "paused" | "ended" | "settled" | "cancelled" | "unknown";

const STATE_NAMES: Record<number, SaleState> = {
  [AUCTION_STATE.NONE]: "none",
  [AUCTION_STATE.ACTIVE]: "active",
  [AUCTION_STATE.PAUSED]: "paused",
  [AUCTION_STATE.ENDED]: "ended",
  [AUCTION_STATE.SETTLED]: "settled",
  [AUCTION_STATE.CANCELLED]: "cancelled",
};

/** The English auction of a 1/1, as the contract answers now. */
export interface Sale {
  readonly saleId: bigint;
  readonly token: Address;
  readonly tokenId: bigint;
  /**
   * `"active"` while bids are taken, `"ended"` once the end time passed and nobody settled yet,
   * `"settled"` after `settle`. The contract derives it from the block time, so it is current
   * as of the block read.
   */
  readonly state: SaleState;
  /** The raw `AuctionState` number. */
  readonly stateCode: number;
  /**
   * The standing top bid in wei and its bidder; 0 and null when nobody holds a bid. (After a
   * bid was returned the contract keeps its amount as a floor; that is not a standing bid.)
   */
  readonly bid: bigint;
  readonly bidder: Address | null;
  /** Who receives the work if the top bid wins. */
  readonly recipient: Address | null;
  /** Unix seconds. A bid inside the last `extensionWindow` seconds moves it. */
  readonly endTime: bigint;
  readonly pausedAt: bigint;
  /** Unix seconds of the latest restart of an unsold Independent Stream work, or 0. */
  readonly restartedAt: bigint;
  /** The least a new bid must pay, in wei; null when the sale takes no bids. */
  readonly minimumBid: bigint | null;
  /** The split wallet that receives the artist portion. */
  readonly seller: Address;
  /** The network's share of the price, out of 100,000. */
  readonly feeShare: number;
  /** The winner who still has to collect the work with `claimDelivery`, or null. */
  readonly pendingDelivery: Address | null;
  /** Unix seconds from which `settleOrRefund` is accepted, or 0. */
  readonly refusableAt: bigint;
  /** The auction's settings: how long a sale runs, the anti-snipe window, the least raise (out of 100,000). */
  readonly config: { readonly duration: number; readonly extensionWindow: number; readonly incrementShare: number };
  /** Seconds after the end before an unsold Independent Stream work can be offered again. */
  readonly restartDelay: number;
  /** The contract's pause: it stops new starts and restarts only. Bids, settling and claims still work. */
  readonly contractPaused: boolean;
}

/**
 * The state of a work's first sale: the top bid, the end time, what a new bid must pay and
 * what can be done next.
 *
 * Contract: [`EnglishAuction.auction`, `auctionClock`, `minimumBid`, `pendingDelivery`,
 * `refusableAt`, `config`,
 * `paused`](https://github.com/6529-Collections/6529-stream/blob/75eb69772d29c743aee15b0f1cc39ea689613da1/src/sales/EnglishAuction.sol).
 */
export async function readSale(client: Client, instance: StreamInstance, ref: WorkRef): Promise<Sale> {
  await assertInstanceChain(client, instance);
  const token = ref.token ?? instance.addresses.stream;
  const id = saleIdOf(token, ref.tokenId);
  const auction = { address: instance.addresses.englishAuction, abi: englishAuctionAbi } as const;
  const [known, minimumBid, pendingDelivery, refusableAt, config, contractPaused, restartDelay] = await Promise.all([
    // Both revert with UnknownSale for a token whose sale never started.
    orOnRevert(
      Promise.all([
        readContract(client, { ...auction, functionName: "auction", args: [id] }),
        readContract(client, { ...auction, functionName: "auctionClock", args: [id] }),
      ]),
      null
    ),
    orOnRevert(readContract(client, { ...auction, functionName: "minimumBid", args: [id] }), null),
    orOnRevert(readContract(client, { ...auction, functionName: "pendingDelivery", args: [id] }), zeroAddress),
    orOnRevert(readContract(client, { ...auction, functionName: "refusableAt", args: [id] }), 0n),
    readContract(client, { ...auction, functionName: "config" }),
    readContract(client, { ...auction, functionName: "paused" }),
    readContract(client, { ...auction, functionName: "RESTART_DELAY" }),
  ]);
  const orNull = (address: Address) => (isAddressEqual(address, zeroAddress) ? null : address);
  const settings = { duration: config.duration, extensionWindow: config.extensionWindow, incrementShare: config.incrementShare };
  if (!known) {
    return {
      saleId: id,
      token,
      tokenId: ref.tokenId,
      state: "none",
      stateCode: AUCTION_STATE.NONE,
      bid: 0n,
      bidder: null,
      recipient: null,
      endTime: 0n,
      pausedAt: 0n,
      restartedAt: 0n,
      minimumBid: null,
      seller: zeroAddress,
      feeShare: 0,
      pendingDelivery: null,
      refusableAt: 0n,
      config: settings,
      restartDelay: Number(restartDelay),
      contractPaused,
    };
  }
  const [state, clock] = known;
  return {
    saleId: id,
    token,
    tokenId: ref.tokenId,
    state: STATE_NAMES[state.state] ?? "unknown",
    stateCode: state.state,
    bid: isAddressEqual(state.bidder, zeroAddress) ? 0n : state.bid,
    bidder: orNull(state.bidder),
    recipient: orNull(state.recipient),
    endTime: state.endTime,
    pausedAt: state.pausedAt,
    restartedAt: clock[3],
    minimumBid: state.state === AUCTION_STATE.ACTIVE ? minimumBid : null,
    seller: state.seller,
    feeShare: Number(state.feeShare),
    pendingDelivery: orNull(pendingDelivery),
    refusableAt,
    config: settings,
    restartDelay: Number(restartDelay),
    contractPaused,
  };
}

/** The terms every new sale runs under now, before any sale exists: what a page shows next to "start a sale". */
export interface SaleTerms {
  /** The asset allowlist the English auction reads (its `allowlist()`). */
  readonly allowlist: Address;
  /** Whether ETH is accepted for new sales. */
  readonly ethActive: boolean;
  /** The opening bid the network set for ETH, in wei. May be 0. */
  readonly openingBid: bigint;
  /**
   * The least a first bid must pay on a sale started without a bid, in wei: the opening
   * bid, and at least 1 wei. A sale started with a first bid then asks more
   * (`readSale(...).minimumBid`).
   */
  readonly firstBidMinimum: bigint;
  /** The least a raise must add in ETH, in wei, whatever the share below gives. */
  readonly incrementFloor: bigint;
  /** The least a raise must add, as a share of the top bid, out of 100,000. */
  readonly incrementShare: number;
  /** How long a sale runs, in seconds. */
  readonly duration: number;
  /** A bid in the last `extensionWindow` seconds moves the end to that long after the bid. */
  readonly extensionWindow: number;
  /** Seconds after the end before an unsold Independent Stream work can be offered again. */
  readonly restartDelay: number;
  /** Seconds after the 1/1's end at which its edition sale closes, on the curated and on the Independent edition auction. */
  readonly editionCloseOffset: { readonly curated: number; readonly independent: number };
}

/**
 * The terms a new sale would run under now: the opening bid and the least raise for ETH, the
 * sale's length and its anti-snipe window, and when an edition sale closes.
 *
 * Use it on a page that shows the terms before a sale starts. For a sale that exists,
 * `readSale` gives what its next bid must pay.
 *
 * The least raise on a sale with a bid is the larger of `incrementShare` of the top bid
 * (rounded up) and `incrementFloor`.
 *
 * Contract: [`EnglishAuction.allowlist`, `config`,
 * `RESTART_DELAY`](https://github.com/6529-Collections/6529-stream/blob/75eb69772d29c743aee15b0f1cc39ea689613da1/src/sales/EnglishAuction.sol)
 * (its `_minimumBid`); [`AssetAllowlist.openingBid`, `incrementFloor`,
 * `isActive`](https://github.com/6529-Collections/6529-stream/blob/75eb69772d29c743aee15b0f1cc39ea689613da1/src/economics/AssetAllowlist.sol);
 * `CLOSE_OFFSET` of the two edition auctions.
 */
export async function readSaleTerms(client: Client, instance: StreamInstance): Promise<SaleTerms> {
  await assertInstanceChain(client, instance);
  const a = instance.addresses;
  const auction = { address: a.englishAuction, abi: englishAuctionAbi } as const;
  // The auction's own allowlist, not the record's: it is what the auction asks.
  const allowlist = await readContract(client, { ...auction, functionName: "allowlist" });
  const assets = { address: allowlist, abi: assetAllowlistAbi } as const;
  const [openingBid, incrementFloor, ethActive, config, restartDelay, curatedClose, independentClose] = await Promise.all([
    readContract(client, { ...assets, functionName: "openingBid", args: [CURRENCY_ETH] }),
    readContract(client, { ...assets, functionName: "incrementFloor", args: [CURRENCY_ETH] }),
    readContract(client, { ...assets, functionName: "isActive", args: [CURRENCY_ETH] }),
    readContract(client, { ...auction, functionName: "config" }),
    readContract(client, { ...auction, functionName: "RESTART_DELAY" }),
    readContract(client, { address: a.editionAuction, abi: uniformEditionAuctionAbi, functionName: "CLOSE_OFFSET" }),
    readContract(client, { address: a.independentEditionAuction, abi: uniformEditionAuctionAbi, functionName: "CLOSE_OFFSET" }),
  ]);
  return {
    allowlist,
    ethActive,
    openingBid,
    firstBidMinimum: openingBid > 1n ? openingBid : 1n,
    incrementFloor,
    incrementShare: config.incrementShare,
    duration: config.duration,
    extensionWindow: config.extensionWindow,
    restartDelay: Number(restartDelay),
    editionCloseOffset: { curated: curatedClose, independent: independentClose },
  };
}

const SALE_STARTED = /*#__PURE__*/ getAbiItem({ abi: englishAuctionAbi, name: "SaleStarted" });
const BID_PLACED = /*#__PURE__*/ getAbiItem({ abi: englishAuctionAbi, name: "BidPlaced" });
const SALE_SETTLED = /*#__PURE__*/ getAbiItem({ abi: englishAuctionAbi, name: "SaleSettled" });

/** One bid on a 1/1. */
export interface SaleBid {
  readonly bidder: Address;
  readonly recipient: Address;
  readonly amount: bigint;
  /** The sale's end time after this bid. */
  readonly endTime: bigint;
  readonly blockNumber: bigint;
  readonly transactionHash: Hex;
}

/** The history of a 1/1's sale, from its events. */
export interface SaleHistory {
  /** The transaction that first started the sale (it carries the item), or null. */
  readonly firstStartTransaction: Hex | null;
  /** How many times the sale started: more than 1 when an unsold work was offered again. */
  readonly starts: number;
  /** The bids of the latest run, newest first. */
  readonly bids: readonly SaleBid[];
  /** How the latest run settled, or null: the buyer (zero address when unsold), the price and the split. */
  readonly settlement: {
    readonly buyer: Address | null;
    readonly price: bigint;
    readonly sellerProceeds: bigint;
    readonly fee: bigint;
    readonly transactionHash: Hex;
  } | null;
}

/** Where a log is in the chain: its block, then its index in that block. */
type Placed = { readonly blockNumber: bigint; readonly logIndex: number };

/** Whether `log` comes later in the chain than `other`. */
function isAfter(log: Placed, other: Placed): boolean {
  return log.blockNumber > other.blockNumber || (log.blockNumber === other.blockNumber && log.logIndex > other.logIndex);
}

/**
 * The bids and the settlement of a work's sale, from the auction's events. A restart keeps
 * the sale ID, so only events after the latest start count.
 *
 * "After" is by block and then by log index. An unsold work's settlement and its restart can
 * be in one block, and that settlement belongs to the earlier run.
 *
 * Contract: the `SaleStarted`, `BidPlaced` and `SaleSettled` events of
 * [`EnglishAuction`](https://github.com/6529-Collections/6529-stream/blob/75eb69772d29c743aee15b0f1cc39ea689613da1/src/sales/EnglishAuction.sol).
 */
export async function readSaleHistory(
  client: Client,
  instance: StreamInstance,
  ref: WorkRef,
  options: LogScanOptions = {}
): Promise<SaleHistory> {
  await assertInstanceChain(client, instance);
  const id = saleIdOf(ref.token ?? instance.addresses.stream, ref.tokenId);
  const address = instance.addresses.englishAuction;
  const [starts, bids, settles] = await Promise.all([
    scanEvents(client, instance, { address, event: SALE_STARTED, args: { saleId: id } }, options),
    scanEvents(client, instance, { address, event: BID_PLACED, args: { saleId: id } }, options),
    scanEvents(client, instance, { address, event: SALE_SETTLED, args: { saleId: id } }, options),
  ]);
  // The earliest and the latest start by place in the chain, whatever order a log source answers in.
  const first = starts.reduce<(typeof starts)[number] | undefined>((found, log) => (found && !isAfter(found, log) ? found : log), undefined);
  const latest = starts.reduce<(typeof starts)[number] | undefined>((found, log) => (found && !isAfter(log, found) ? found : log), undefined);
  const ofLatestRun = (log: Placed) => latest === undefined || isAfter(log, latest);
  const settled = settles.filter(ofLatestRun).reduce<(typeof settles)[number] | undefined>((found, log) => (found && !isAfter(log, found) ? found : log), undefined);
  return {
    firstStartTransaction: first?.transactionHash ?? null,
    starts: starts.length,
    bids: bids
      .filter(ofLatestRun)
      .sort((a, b) => (isAfter(a, b) ? -1 : isAfter(b, a) ? 1 : 0))
      .map((log) => ({
        bidder: log.args.bidder,
        recipient: log.args.recipient,
        amount: log.args.amount,
        endTime: log.args.endTime,
        blockNumber: log.blockNumber,
        transactionHash: log.transactionHash,
      })),
    settlement: settled
      ? {
          buyer: isAddressEqual(settled.args.buyer, zeroAddress) ? null : settled.args.buyer,
          price: settled.args.price,
          sellerProceeds: settled.args.sellerProceeds,
          fee: settled.args.fee,
          transactionHash: settled.transactionHash,
        }
      : null,
  };
}
