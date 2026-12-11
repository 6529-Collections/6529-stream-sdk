// SPDX-License-Identifier: Apache-2.0
import { type Hex } from "viem";
import { describe, expect, it } from "vitest";

import { attestFileComplete, contentStoreAbiForTests, type StreamClients } from "./helpers/exports.js";
import { instance } from "./helpers/instance.js";
import { minedRpc } from "./helpers/mined.js";
import { MockRevert, mockChain } from "./helpers/mockChain.js";
import { chainOnlyWallet } from "./helpers/wallet.js";

const hash = (byte: string): Hex => `0x${byte.repeat(32)}`;
const store = instance.addresses.contentStore;

describe("attesting that a file is complete", () => {
  const fileId = hash("f1");
  /**
   * A content store that holds every chunk of one file of `chunkCount` chunks, so `isComplete`
   * is true from the start, and whose attested prefix moves only when `attestComplete` is sent.
   */
  const setup = (chunkCount: bigint, attested: bigint) => {
    const state = { attested, sent: [] as bigint[] };
    const clients: StreamClients = {
      public: mockChain({
        chainId: instance.chainId,
        pollingInterval: 20,
        contracts: {
          [store]: {
            abi: contentStoreAbiForTests,
            functions: {
              fileInfo: (id: Hex) => {
                if (id !== fileId) throw new MockRevert("ContentFileUnknown", [id]);
                return { sha256Hash: hash("aa"), length: chunkCount * 24_575n, chunkCount, encoding: 0, mimeType: "image/png", digestKind: 0 };
              },
              isComplete: () => true,
              completeThrough: () => state.attested,
              attestComplete: (_id: Hex, maxChunks: bigint) => state.attested + maxChunks >= chunkCount,
            },
          },
        },
        rpc: minedRpc({ to: store }),
      }),
      wallet: chainOnlyWallet(instance.chainId),
      sendTransaction: (request) => {
        const maxChunks = request.args[1] as bigint;
        state.sent.push(maxChunks);
        state.attested = state.attested + maxChunks > chunkCount ? chunkCount : state.attested + maxChunks;
        return Promise.resolve(hash(`${state.sent.length}`.padStart(2, "0")));
      },
    };
    return { state, clients };
  };

  it("attests a file whose chunks are all stored and that nobody attested", async () => {
    const { state, clients } = setup(1n, 0n);
    const result = await attestFileComplete(clients, instance, { fileId });
    expect(state.sent).toEqual([64n]);
    expect(result).toMatchObject({ complete: true, completeThrough: 1n, chunkCount: 1n });
    expect(result.transactions.map((sent) => sent.hash)).toEqual([hash("01")]);
  });

  it("sends nothing for a file that is attested in full", async () => {
    const { state, clients } = setup(3n, 3n);
    expect(await attestFileComplete(clients, instance, { fileId })).toEqual({ complete: true, completeThrough: 3n, chunkCount: 3n, transactions: [] });
    expect(state.sent).toEqual([]);
  });

  it("goes on in steps until the attested prefix is the chunk count", async () => {
    const { state, clients } = setup(5n, 1n);
    const result = await attestFileComplete(clients, instance, { fileId, chunksPerCall: 2 });
    expect(state.sent).toEqual([2n, 2n]);
    expect(result).toMatchObject({ complete: true, completeThrough: 5n, chunkCount: 5n });
  });

  it("says how far it got when the transactions allowed run out", async () => {
    const { state, clients } = setup(10n, 0n);
    const result = await attestFileComplete(clients, instance, { fileId, chunksPerCall: 3, maxTransactions: 2 });
    expect(state.sent).toEqual([3n, 3n]);
    expect(result).toMatchObject({ complete: false, completeThrough: 6n, chunkCount: 10n });
    expect(result.transactions).toHaveLength(2);
  });

  it("refuses a step of no chunks, which would never end", async () => {
    const { state, clients } = setup(2n, 0n);
    for (const chunksPerCall of [0, -1, 1.5]) {
      await expect(attestFileComplete(clients, instance, { fileId, chunksPerCall })).rejects.toMatchObject({ code: "INVALID_INPUT" });
    }
    await expect(attestFileComplete(clients, instance, { fileId, maxTransactions: -1 })).rejects.toMatchObject({ code: "INVALID_INPUT" });
    expect(state.sent).toEqual([]);
  });
});
