// SPDX-License-Identifier: Apache-2.0
import { zeroAddress, type Address, type Hex } from "viem";
import { describe, expect, it } from "vitest";

import { readSaleHistory, type EventLogs, type LogSource } from "./helpers/exports.js";
import { instance, vectors } from "./helpers/instance.js";
import { mockChain } from "./helpers/mockChain.js";

const hash = (byte: string): Hex => `0x${byte.repeat(32)}`;
const token = vectors.independent.token as Address;
const bidder = vectors.independent.artist as Address;

/** One decoded log of the auction, at a place in the chain. Only the fields the read uses are filled. */
const at = (blockNumber: bigint, logIndex: number, transaction: string, args: Record<string, unknown>) => ({ blockNumber, logIndex, transactionHash: hash(transaction), args });
const bid = (blockNumber: bigint, logIndex: number, transaction: string, amount: bigint) => at(blockNumber, logIndex, transaction, { bidder, recipient: bidder, amount, endTime: 9n });
const unsold = (blockNumber: bigint, logIndex: number, transaction: string) => at(blockNumber, logIndex, transaction, { buyer: zeroAddress, price: 0n, sellerProceeds: 0n, fee: 0n });

/** A log source that answers each event's logs from a list, so the test states the chain order itself. */
const history = (logs: { readonly SaleStarted: unknown[]; readonly BidPlaced: unknown[]; readonly SaleSettled: unknown[] }) => {
  const source: LogSource = (query) => Promise.resolve(logs[query.event.name as keyof typeof logs] as unknown as EventLogs<typeof query.event>);
  return readSaleHistory(mockChain({ chainId: instance.chainId, contracts: {} }), instance, { token, tokenId: 1n }, { logSource: source });
};

describe("the history of a sale that was offered again", () => {
  it("leaves the earlier run's settlement out when the restart is later in the same block", async () => {
    // A late settlement and the restart can share a block: the restart delay runs from the
    // earlier run's scheduled end, and the settlement can come at any time after it.
    const page = await history({
      SaleStarted: [at(100n, 0, "a0", {}), at(70_000n, 6, "a6", {})],
      BidPlaced: [],
      SaleSettled: [unsold(70_000n, 4, "a4")],
    });
    expect(page.starts).toBe(2);
    expect(page.firstStartTransaction).toBe(hash("a0"));
    expect(page.settlement).toBeNull();
    expect(page.bids).toEqual([]);
  });

  it("counts a bid and a settlement of the same block only when they come after the latest start", async () => {
    const page = await history({
      SaleStarted: [at(100n, 0, "a0", {}), at(70_000n, 6, "a6", {})],
      BidPlaced: [bid(150n, 0, "b0", 1n), bid(70_000n, 5, "b5", 2n), bid(70_000n, 7, "b7", 3n), bid(70_010n, 0, "b9", 4n)],
      SaleSettled: [unsold(70_000n, 4, "a4"), unsold(80_000n, 1, "c1")],
    });
    expect(page.bids.map((placed) => placed.amount)).toEqual([4n, 3n]);
    expect(page.settlement?.transactionHash).toBe(hash("c1"));
  });

  it("orders by block and log index, whatever order a log source answers in", async () => {
    const page = await history({
      SaleStarted: [at(70_000n, 6, "a6", {}), at(100n, 0, "a0", {})],
      BidPlaced: [],
      SaleSettled: [unsold(80_000n, 1, "c1"), unsold(70_000n, 4, "a4")],
    });
    expect(page.firstStartTransaction).toBe(hash("a0"));
    expect(page.settlement?.transactionHash).toBe(hash("c1"));
  });

  it("a sale that started once keeps its bids and its settlement", async () => {
    const page = await history({
      SaleStarted: [at(100n, 3, "a0", {})],
      BidPlaced: [bid(100n, 4, "a0", 1n), bid(120n, 0, "b1", 2n)],
      SaleSettled: [unsold(200n, 0, "c1")],
    });
    expect(page.starts).toBe(1);
    expect(page.bids.map((placed) => placed.amount)).toEqual([2n, 1n]);
    expect(page.settlement).toMatchObject({ buyer: null, transactionHash: hash("c1") });
  });
});
