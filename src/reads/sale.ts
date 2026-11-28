// SPDX-License-Identifier: Apache-2.0
import { getAbiItem, isAddressEqual, zeroAddress, type Address, type Client, type Hex } from "viem";
import { readContract } from "viem/actions";

import { AUCTION_STATE } from "../constants.js";
import { englishAuctionAbi } from "../generated/abis/EnglishAuction.js";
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
 * Contract: [`EnglishAuction.auction`, `auctionClock`, `minimumBid`, `pendingDelivery`, `refusableAt`, `config`, `paused`](https://github.com/6529-Collections/6529-stream/blob/c6d4965861907841519cf3878c9db7052424a9a0/src/sales/EnglishAuction.sol).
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

/**
 * The bids and the settlement of a work's sale, from the auction's events. A restart keeps
 * the sale ID, so only events since the latest start count.
 *
 * Contract: the `SaleStarted`, `BidPlaced` and `SaleSettled` events of [`EnglishAuction`](https://github.com/6529-Collections/6529-stream/blob/c6d4965861907841519cf3878c9db7052424a9a0/src/sales/EnglishAuction.sol).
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
  const since = starts.at(-1)?.blockNumber ?? 0n;
  const settled = settles.filter((log) => log.blockNumber >= since).at(-1);
  return {
    firstStartTransaction: starts[0]?.transactionHash ?? null,
    starts: starts.length,
    bids: bids
      .filter((log) => log.blockNumber >= since)
      .map((log) => ({
        bidder: log.args.bidder,
        recipient: log.args.recipient,
        amount: log.args.amount,
        endTime: log.args.endTime,
        blockNumber: log.blockNumber,
        transactionHash: log.transactionHash,
      }))
      .reverse(),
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
