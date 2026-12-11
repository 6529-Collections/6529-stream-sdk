// SPDX-License-Identifier: Apache-2.0
import { createPublicClient, custom, parseAbiItem, RpcRequestError } from "viem";
import { sepolia } from "viem/chains";
import { describe, expect, it } from "vitest";

import { HistoryUnavailableError, scanEvents } from "../src/index.js";
import { instance } from "./helpers/instance.js";

const event = parseAbiItem("event Ping(uint256 indexed id)");

/** A node that answers the block number, and refuses the first `refusals` log requests as past its head. */
function lagging(refusals: number, message: string) {
  let asked = 0;
  const client = createPublicClient({
    chain: sepolia,
    transport: custom(
      {
        request: ({ method }: { method: string }) => {
          if (method === "eth_blockNumber") return Promise.resolve("0x64");
          if (method !== "eth_getLogs") return Promise.reject(new Error(`unexpected ${method}`));
          asked += 1;
          if (asked <= refusals) return Promise.reject(new RpcRequestError({ body: {}, url: "http://node", error: { code: -32602, message } }));
          return Promise.resolve([]);
        },
      },
      { retryCount: 0 }
    ),
  });
  return { client, asked: () => asked };
}

/** A node that refuses the first `refusals` log requests as pruned history (EIP-4444). */
function pruning(refusals: number) {
  let asked = 0;
  const client = createPublicClient({
    chain: sepolia,
    transport: custom(
      {
        request: ({ method }: { method: string }) => {
          if (method === "eth_blockNumber") return Promise.resolve("0x64");
          asked += 1;
          if (asked <= refusals) return Promise.reject(new RpcRequestError({ body: {}, url: "http://node", error: { code: 4444, message: "pruned history unavailable" } }));
          return Promise.resolve([]);
        },
      },
      { retryCount: 0 }
    ),
  });
  return { client, asked: () => asked };
}

describe("scanEvents on an RPC that has pruned history", () => {
  const query = { address: instance.addresses.stream, event };

  it("asks again: another node of the same provider may still have the logs", async () => {
    const node = pruning(3);
    expect(await scanEvents(node.client, instance, query, { fromBlock: 90n })).toEqual([]);
    expect(node.asked()).toBe(4);
  }, 15_000);

  it("then says so with a typed error that names the range", async () => {
    const node = pruning(10);
    const error: unknown = await scanEvents(node.client, instance, query, { fromBlock: 90n }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(HistoryUnavailableError);
    expect(error).toMatchObject({ code: "HISTORY_UNAVAILABLE", fromBlock: 90n, toBlock: 100n });
    expect((error as Error).message).toMatch(/pruned that history/);
    expect(node.asked()).toBe(4);
  }, 15_000);
});

describe("scanEvents on an RPC whose nodes disagree about the head", () => {
  const query = { address: instance.addresses.stream, event };

  it("asks again when the range is said to be beyond the head", async () => {
    const node = lagging(2, "block range extends beyond current head block");
    expect(await scanEvents(node.client, instance, query, { fromBlock: 90n })).toEqual([]);
    expect(node.asked()).toBe(3);
  });

  it("gives up after three more tries, with the node's own error", async () => {
    const node = lagging(10, "block range extends beyond current head block");
    await expect(scanEvents(node.client, instance, query, { fromBlock: 90n })).rejects.toThrow(/beyond current head/);
    expect(node.asked()).toBe(4);
  }, 15_000);

  it("does not ask again for any other failure", async () => {
    const node = lagging(10, "query returned more than 10000 results");
    await expect(scanEvents(node.client, instance, query, { fromBlock: 90n })).rejects.toThrow(/more than 10000/);
    expect(node.asked()).toBe(1);
  });
});
