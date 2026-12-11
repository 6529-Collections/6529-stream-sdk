// SPDX-License-Identifier: Apache-2.0
import { isAddressEqual, parseEventLogs, zeroAddress, type Address } from "viem";
import { readContract } from "viem/actions";

import { FlowError } from "../errors.js";
import { englishAuctionAbi } from "../generated/abis/EnglishAuction.js";
import { saleId as saleIdOf } from "../hashing/ids.js";
import type { StreamInstance } from "../instance.js";
import type { WorkRef } from "../reads/work.js";
import { accountOf, send, type Sent, type StreamClients } from "./shared.js";

function auctionOf(instance: StreamInstance) {
  return { address: instance.addresses.englishAuction, abi: englishAuctionAbi } as const;
}

function idOf(instance: StreamInstance, ref: WorkRef): bigint {
  return saleIdOf(ref.token ?? instance.addresses.stream, ref.tokenId);
}

/**
 * Bids on a 1/1. `amount` is the whole bid in wei and must be at least
 * `readSale(...).minimumBid`. The bidder it outbids is credited, not paid: they withdraw with
 * `claimAuctionCredit`.
 *
 * A bid inside the auction's extension window, the last 900 seconds of a sale on the
 * `sepolia-r12` and `sepolia-r10` instances, moves the end.
 *
 * `recipient` receives the work if the bid wins. Default: the bidder.
 *
 * Contract: [`EnglishAuction.bid`,
 * `minimumBid`](https://github.com/6529-Collections/6529-stream/blob/75eb69772d29c743aee15b0f1cc39ea689613da1/src/sales/EnglishAuction.sol).
 */
export async function placeBid(
  clients: StreamClients,
  instance: StreamInstance,
  args: WorkRef & { readonly amount: bigint; readonly recipient?: Address }
): Promise<Sent> {
  const id = idOf(instance, args);
  const minimum = await readContract(clients.public, { ...auctionOf(instance), functionName: "minimumBid", args: [id] });
  if (args.amount < minimum) {
    throw new FlowError("INVALID_INPUT", `The bid must be at least ${minimum} wei.`);
  }
  return send(clients, instance, {
    ...auctionOf(instance),
    functionName: "bid",
    args: [id, args.recipient ?? zeroAddress],
    value: args.amount,
  });
}

/**
 * Finishes a sale after its end. Anyone can send it.
 *
 * A sold work goes to the winner, or waits for `claimDelivery` if it could not be delivered,
 * and the price is split. An unsold curated work goes to the museum. An unsold Independent
 * Stream work stays in the auction and can be offered again (`restartSale`).
 *
 * Contract:
 * [`EnglishAuction.settle`](https://github.com/6529-Collections/6529-stream/blob/75eb69772d29c743aee15b0f1cc39ea689613da1/src/sales/EnglishAuction.sol).
 */
export async function settleSale(clients: StreamClients, instance: StreamInstance, ref: WorkRef): Promise<Sent> {
  return send(clients, instance, { ...auctionOf(instance), functionName: "settle", args: [idOf(instance, ref)] });
}

/**
 * Withdraws the ETH credited to the connected wallet on the English auction (outbid bids),
 * to `to` (default: the wallet itself).
 *
 * Contract:
 * [`EnglishAuction.claim`](https://github.com/6529-Collections/6529-stream/blob/75eb69772d29c743aee15b0f1cc39ea689613da1/src/sales/EnglishAuction.sol).
 *
 * @returns the transaction and the amount withdrawn in wei.
 */
export async function claimAuctionCredit(clients: StreamClients, instance: StreamInstance, to?: Address): Promise<Sent & { amount: bigint }> {
  const account = accountOf(clients);
  const sent = await send(clients, instance, { ...auctionOf(instance), functionName: "claim", args: [to ?? account] });
  const claimed = parseEventLogs({ abi: englishAuctionAbi, logs: sent.receipt.logs, eventName: "Claimed" }).filter((log) =>
    isAddressEqual(log.address, instance.addresses.englishAuction)
  );
  return { ...sent, amount: claimed.reduce((sum, log) => sum + log.args.amount, 0n) };
}

/**
 * Collects a work whose delivery did not go through at settlement, to `to` (default: the
 * wallet itself). The recipient the bid named can (`readSale(...).pendingDelivery`), and so can
 * the bidder.
 *
 * Contract:
 * [`EnglishAuction.claimDelivery`](https://github.com/6529-Collections/6529-stream/blob/75eb69772d29c743aee15b0f1cc39ea689613da1/src/sales/EnglishAuction.sol).
 */
export async function claimDelivery(clients: StreamClients, instance: StreamInstance, args: WorkRef & { readonly to?: Address }): Promise<Sent> {
  return send(clients, instance, {
    ...auctionOf(instance),
    functionName: "claimDelivery",
    args: [idOf(instance, args), args.to ?? accountOf(clients)],
  });
}

/**
 * Offers an unsold Independent Stream work again: a new sale under the same sale ID. Anyone
 * can send it, from `restartDelay` seconds after the end. Curated works are never offered
 * again: unsold, they go to the museum.
 *
 * Contract:
 * [`EnglishAuction.restart`](https://github.com/6529-Collections/6529-stream/blob/75eb69772d29c743aee15b0f1cc39ea689613da1/src/sales/EnglishAuction.sol).
 */
export async function restartSale(clients: StreamClients, instance: StreamInstance, ref: WorkRef & { readonly token: Address }): Promise<Sent> {
  return send(clients, instance, { ...auctionOf(instance), functionName: "restart", args: [idOf(instance, ref)] });
}

/**
 * Settles an ended Independent Stream sale, or, if its token contract refuses the settlement,
 * returns the top bid to its bidder as a credit and leaves the work to be offered again.
 * Accepted from `readSale(...).refusableAt`. Anyone can send it.
 *
 * Contract:
 * [`EnglishAuction.settleOrRefund`](https://github.com/6529-Collections/6529-stream/blob/75eb69772d29c743aee15b0f1cc39ea689613da1/src/sales/EnglishAuction.sol).
 */
export async function settleOrRefund(clients: StreamClients, instance: StreamInstance, ref: WorkRef & { readonly token: Address }): Promise<Sent> {
  return send(clients, instance, { ...auctionOf(instance), functionName: "settleOrRefund", args: [idOf(instance, ref)] });
}

/**
 * Sends a rescued work the auction still holds to the museum. Anyone can.
 *
 * It applies only to a work that sits in this auction and whose recorded outcome is "rescued":
 * the network moved it out of a removed sale contract. For any other work the call reverts and
 * the work stays where it is.
 *
 * Contract:
 * [`EnglishAuction.sendRescuedToMuseum`](https://github.com/6529-Collections/6529-stream/blob/75eb69772d29c743aee15b0f1cc39ea689613da1/src/sales/EnglishAuction.sol).
 */
export async function sendRescuedToMuseum(clients: StreamClients, instance: StreamInstance, ref: WorkRef): Promise<Sent> {
  return send(clients, instance, { ...auctionOf(instance), functionName: "sendRescuedToMuseum", args: [idOf(instance, ref)] });
}

/**
 * The top bidder takes their bid back from a sale the network paused. Not possible in a
 * running sale. The bid is credited, not paid: withdraw it with `claimAuctionCredit`.
 *
 * Contract:
 * [`EnglishAuction.withdrawBid`](https://github.com/6529-Collections/6529-stream/blob/75eb69772d29c743aee15b0f1cc39ea689613da1/src/sales/EnglishAuction.sol).
 */
export async function withdrawBid(clients: StreamClients, instance: StreamInstance, ref: WorkRef): Promise<Sent> {
  return send(clients, instance, { ...auctionOf(instance), functionName: "withdrawBid", args: [idOf(instance, ref)] });
}
