// SPDX-License-Identifier: Apache-2.0
import { isAddressEqual, parseEventLogs, type Address } from "viem";
import { readContract } from "viem/actions";

import { CURRENCY_ETH, EDITION_STATUS } from "../constants.js";
import { FlowError } from "../errors.js";
import { uniformEditionAuctionAbi } from "../generated/abis/UniformEditionAuction.js";
import type { StreamInstance } from "../instance.js";
import type { EditionVenue } from "../reads/editionSale.js";
import { accountOf, assertReady, send, type Sent, type StreamClients } from "./shared.js";
import { tracked, type Progress } from "./steps.js";

/** Which edition sale: the auction contract (`readEditionSale(...).auction`) and the sale ID. */
export interface EditionSaleRef {
  readonly auction: EditionVenue["auction"];
  readonly saleId: bigint;
}

function on(ref: Pick<EditionSaleRef, "auction">) {
  return { address: ref.auction, abi: uniformEditionAuctionAbi } as const;
}

/** Refuses an auction address that is not one of the instance's two edition auctions: these actions send ETH to it. */
function assertAuction(instance: StreamInstance, ref: Pick<EditionSaleRef, "auction">): void {
  const known = [instance.addresses.editionAuction, instance.addresses.independentEditionAuction];
  if (!known.some((address) => isAddressEqual(address, ref.auction))) {
    throw new FlowError("INVALID_INPUT", `${ref.auction} is not an edition auction of instance ${instance.name}.`);
  }
}

/**
 * Bids for `quantity` copies at price step `step` of the sale's ladder. The bid pays exactly
 * `stepPrice(step) * quantity`, read from the contract here.
 *
 * Every winner pays the one clearing price in the end; what was paid above it comes back when
 * the bid is claimed.
 *
 * Contract: [`UniformEditionAuction.bid`,
 * `stepPrice`](https://github.com/6529-Collections/6529-stream/blob/75eb69772d29c743aee15b0f1cc39ea689613da1/src/sales/UniformEditionAuction.sol).
 *
 * @returns the transaction, the bid's ID (needed to raise and to claim) and what was paid.
 */
export async function bidEdition(
  clients: StreamClients,
  instance: StreamInstance,
  args: EditionSaleRef & { readonly step: number; readonly quantity: number }
): Promise<Sent & { bidId: bigint; paid: bigint }> {
  assertAuction(instance, args);
  if (!Number.isSafeInteger(args.quantity) || args.quantity <= 0) {
    throw new FlowError("INVALID_INPUT", "The quantity is a whole number of at least 1.");
  }
  const price = await readContract(clients.public, { ...on(args), functionName: "stepPrice", args: [args.saleId, BigInt(args.step)] });
  const paid = price * BigInt(args.quantity);
  const sent = await send(clients, instance, {
    ...on(args),
    functionName: "bid",
    args: [args.saleId, BigInt(args.step), BigInt(args.quantity)],
    value: paid,
  });
  const account = accountOf(clients);
  const placed = parseEventLogs({ abi: uniformEditionAuctionAbi, logs: sent.receipt.logs, eventName: "BidPlaced" }).find(
    (log) => isAddressEqual(log.address, args.auction) && log.args.saleId === args.saleId && isAddressEqual(log.args.bidder, account)
  );
  if (!placed) throw new FlowError("MISSING_EVENT", "The transaction emitted no BidPlaced for this wallet.");
  return { ...sent, bidId: placed.args.bidId, paid };
}

/**
 * Moves the wallet's bid up to a higher price step, paying exactly the difference for every
 * unit. A raised bid joins the back of its new step.
 *
 * Contract: [`UniformEditionAuction.raise`, `bidOf`,
 * `stepPrice`](https://github.com/6529-Collections/6529-stream/blob/75eb69772d29c743aee15b0f1cc39ea689613da1/src/sales/UniformEditionAuction.sol).
 */
export async function raiseEditionBid(
  clients: StreamClients,
  instance: StreamInstance,
  args: EditionSaleRef & { readonly bidId: bigint; readonly newStep: number }
): Promise<Sent & { paid: bigint }> {
  assertAuction(instance, args);
  const current = await readContract(clients.public, { ...on(args), functionName: "bidOf", args: [args.saleId, args.bidId] });
  if (args.newStep <= current.step) throw new FlowError("INVALID_INPUT", "A bid can only be raised to a higher step.");
  const [from, to] = await Promise.all([
    readContract(clients.public, { ...on(args), functionName: "stepPrice", args: [args.saleId, BigInt(current.step)] }),
    readContract(clients.public, { ...on(args), functionName: "stepPrice", args: [args.saleId, BigInt(args.newStep)] }),
  ]);
  const paid = (to - from) * BigInt(current.quantity);
  const sent = await send(clients, instance, {
    ...on(args),
    functionName: "raise",
    args: [args.saleId, args.bidId, BigInt(args.newStep)],
    value: paid,
  });
  return { ...sent, paid };
}

/**
 * Settles a closed edition sale. Anyone can.
 *
 * Settlement runs in calls of bounded gas, so this sends as many transactions as it takes, at
 * most `maxTransactions` (default 20). Before each one it asks the contract for the caller's
 * next slice of the order.
 *
 * It can settle only after the sale closed and its 1/1 was settled or cancelled.
 *
 * Contract: [`UniformEditionAuction.settle`,
 * `settlementOrderFor`](https://github.com/6529-Collections/6529-stream/blob/75eb69772d29c743aee15b0f1cc39ea689613da1/src/sales/UniformEditionAuction.sol).
 *
 * @returns the transactions sent, whether the sale is settled now, and whether it ended void
 * instead (its 1/1 was cancelled: every bidder takes their ETH back with `claimEditionBid`).
 * @throws IncompleteActionError when a step fails after an earlier settlement was mined. It
 * carries the hashes mined so far; the contract keeps the progress, so a new call goes on.
 */
export async function settleEditionSale(
  clients: StreamClients,
  instance: StreamInstance,
  args: EditionSaleRef & { readonly maxTransactions?: number }
): Promise<{ settled: boolean; voided: boolean; transactions: Sent[] }> {
  assertAuction(instance, args);
  // Checked before the first read: a sale that is settled already returns without a send.
  const account = await assertReady(clients, instance);
  const transactions: Sent[] = [];
  const progress: Progress = { action: "settleEditionSale", transactions: [], step: null, context: { saleId: args.saleId } };
  const state = async () => {
    const sale = await readContract(clients.public, { ...on(args), functionName: "auction", args: [args.saleId] });
    return { settled: sale.status === EDITION_STATUS.SETTLED, voided: sale.status === EDITION_STATUS.VOID };
  };
  return tracked(progress, async () => {
    for (let round = 0; round < (args.maxTransactions ?? 20); round++) {
      const now = await state();
      if (now.settled || now.voided) return { ...now, transactions };
      // The caller's own remaining slice. The contract keeps each settler's progress and refuses
      // an order that starts before it, so the whole order is right only for a first call;
      // this answer is right in every state, including when an earlier run stopped half way.
      const order = await readContract(clients.public, { ...on(args), functionName: "settlementOrderFor", args: [args.saleId, account] });
      progress.step = "settle";
      const sent = await send(clients, instance, { ...on(args), functionName: "settle", args: [args.saleId, order] });
      transactions.push(sent);
      progress.transactions.push(sent.hash);
      progress.step = null;
    }
    return { ...(await state()), transactions };
  });
}

/**
 * Claims the wallet's bid after settlement: the copies it won are minted to `to` (default:
 * the wallet itself), and the ETH it did not spend is paid back.
 *
 * Contract:
 * [`UniformEditionAuction.claimBid`](https://github.com/6529-Collections/6529-stream/blob/75eb69772d29c743aee15b0f1cc39ea689613da1/src/sales/UniformEditionAuction.sol).
 *
 * @returns the transaction, the copies won and the ETH returned.
 */
export async function claimEditionBid(
  clients: StreamClients,
  instance: StreamInstance,
  args: EditionSaleRef & { readonly bidId: bigint; readonly to?: Address }
): Promise<Sent & { unitsWon: bigint; refund: bigint }> {
  assertAuction(instance, args);
  const sent = await send(clients, instance, {
    ...on(args),
    functionName: "claimBid",
    args: [args.saleId, args.bidId, args.to ?? accountOf(clients)],
  });
  return { ...sent, ...claimedOf(sent, args) };
}

/**
 * Claims someone else's bid for them. Anyone can: the copies go to the bidder, and the refund
 * is credited to the bidder, who withdraws it with `claimEditionCredit`.
 *
 * Contract:
 * [`UniformEditionAuction.claimBidFor`](https://github.com/6529-Collections/6529-stream/blob/75eb69772d29c743aee15b0f1cc39ea689613da1/src/sales/UniformEditionAuction.sol).
 */
export async function claimEditionBidFor(
  clients: StreamClients,
  instance: StreamInstance,
  args: EditionSaleRef & { readonly bidId: bigint }
): Promise<Sent & { unitsWon: bigint; refund: bigint }> {
  assertAuction(instance, args);
  const sent = await send(clients, instance, { ...on(args), functionName: "claimBidFor", args: [args.saleId, args.bidId] });
  return { ...sent, ...claimedOf(sent, args) };
}

function claimedOf(sent: Sent, args: EditionSaleRef & { readonly bidId: bigint }): { unitsWon: bigint; refund: bigint } {
  const claimed = parseEventLogs({ abi: uniformEditionAuctionAbi, logs: sent.receipt.logs, eventName: "BidClaimed" }).find(
    (log) => isAddressEqual(log.address, args.auction) && log.args.saleId === args.saleId && log.args.bidId === args.bidId
  );
  if (!claimed) throw new FlowError("MISSING_EVENT", "The transaction emitted no BidClaimed for this bid.");
  return { unitsWon: claimed.args.unitsWon, refund: claimed.args.refund };
}

/**
 * Withdraws the ETH credited to the connected wallet on an edition auction (refunds that were
 * credited instead of paid), to `to` (default: the wallet itself).
 *
 * Contract:
 * [`UniformEditionAuction.claim`](https://github.com/6529-Collections/6529-stream/blob/75eb69772d29c743aee15b0f1cc39ea689613da1/src/sales/UniformEditionAuction.sol)
 * with the ETH currency (the zero address).
 */
export async function claimEditionCredit(
  clients: StreamClients,
  instance: StreamInstance,
  args: Pick<EditionSaleRef, "auction"> & { readonly to?: Address }
): Promise<Sent> {
  assertAuction(instance, args);
  return send(clients, instance, {
    address: args.auction,
    abi: uniformEditionAuctionAbi,
    functionName: "claim",
    args: [CURRENCY_ETH, args.to ?? accountOf(clients)],
  });
}

/**
 * Voids an edition sale that can no longer settle (`readEditionSale(...).abandonable`), so
 * every bidder can take their ETH back. Anyone can.
 *
 * Contract:
 * [`UniformEditionAuction.abandon`](https://github.com/6529-Collections/6529-stream/blob/75eb69772d29c743aee15b0f1cc39ea689613da1/src/sales/UniformEditionAuction.sol).
 */
export async function abandonEditionSale(clients: StreamClients, instance: StreamInstance, args: EditionSaleRef): Promise<Sent> {
  assertAuction(instance, args);
  return send(clients, instance, { ...on(args), functionName: "abandon", args: [args.saleId] });
}
