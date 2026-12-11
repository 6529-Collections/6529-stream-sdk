// SPDX-License-Identifier: Apache-2.0
import { encodeFunctionData, toHex, zeroAddress, type Address, type Hex } from "viem";
import { describe, expect, it } from "vitest";

import {
  attestFileComplete,
  contentStoreAbiForTests,
  isStreamSdkError,
  saleId,
  settleSale,
  signReplacementAcceptance,
  type StreamClients,
  type StreamSignRequest,
  type StreamTxRequest,
} from "./helpers/exports.js";
import { instance } from "./helpers/instance.js";
import { minedRpc, rpcReceipt, rpcTransaction } from "./helpers/mined.js";
import { MockRevert, mockBlock, mockChain } from "./helpers/mockChain.js";
import { chainOnlyWallet, testAccount } from "./helpers/wallet.js";
import { englishAuctionAbi } from "../src/generated/abis/EnglishAuction.js";

const hash = (byte: string): Hex => `0x${byte.repeat(32)}`;
const store = instance.addresses.contentStore;
const auction = instance.addresses.englishAuction;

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

describe("a transaction replaced while it was pending", () => {
  const submitted = hash("a1");
  const mined = hash("b2");
  const settle = (tokenId: bigint): Hex => encodeFunctionData({ abi: englishAuctionAbi, functionName: "settle", args: [saleId(instance.addresses.stream, tokenId)] });
  /**
   * The wallet answers `submitted` for a settlement, and the chain never mines it: another
   * transaction of the same sender and nonce is in every block instead. viem's own wait finds it.
   */
  const clients = (replacement: { readonly to: Address; readonly input: Hex; readonly value?: bigint; readonly reverted?: boolean }): StreamClients => {
    let polls = 0;
    const other = rpcTransaction(mined, { ...replacement, nonce: 7 });
    return {
      public: mockChain({
        chainId: instance.chainId,
        pollingInterval: 20,
        contracts: { [auction]: { abi: englishAuctionAbi, functions: { settle: () => undefined } } },
        rpc: {
          eth_blockNumber: () => toHex(16 + polls++),
          eth_getTransactionByHash: ([asked]: [Hex]) => (asked === submitted ? rpcTransaction(submitted, { to: auction, input: settle(2n), nonce: 7, pending: true }) : other),
          eth_getTransactionReceipt: ([asked]: [Hex]) => (asked === mined ? rpcReceipt(mined, { to: replacement.to, ...(replacement.reverted ? { reverted: true } : {}) }) : null),
          eth_getBlockByNumber: ([, full]: [Hex, boolean]) => mockBlock({ number: 16n, transactions: full ? [other] : [mined] }),
        },
      }),
      wallet: chainOnlyWallet(instance.chainId),
      sendTransaction: () => Promise.resolve(submitted),
    };
  };

  it("the same call at a higher fee is the action's transaction: the mined hash is returned, and the submitted one kept", async () => {
    const result = await settleSale(clients({ to: auction, input: settle(2n) }), instance, { tokenId: 2n });
    expect(result.hash).toBe(mined);
    expect(result.submittedHash).toBe(submitted);
    expect(result.receipt.transactionHash).toBe(mined);
  });

  it("a cancellation is not a settlement: the action throws, with both hashes", async () => {
    const failure = await settleSale(clients({ to: testAccount.address, input: "0x" }), instance, { tokenId: 2n }).then(
      () => null,
      (error: unknown) => error
    );
    expect(failure).toMatchObject({ name: "TransactionReplacedError", code: "TRANSACTION_REPLACED", reason: "cancelled", submittedHash: submitted, minedHash: mined });
    expect(isStreamSdkError(failure, "TRANSACTION_REPLACED")).toBe(true);
  });

  it("another call in its place is not the action's either, also to the same contract with the same value", async () => {
    await expect(settleSale(clients({ to: auction, input: settle(3n) }), instance, { tokenId: 2n })).rejects.toMatchObject({
      code: "TRANSACTION_REPLACED",
      reason: "replaced",
      submittedHash: submitted,
      minedHash: mined,
    });
    await expect(settleSale(clients({ to: auction, input: settle(2n), value: 1n }), instance, { tokenId: 2n })).rejects.toMatchObject({ code: "TRANSACTION_REPLACED", reason: "replaced" });
    await expect(settleSale(clients({ to: zeroAddress, input: settle(2n) }), instance, { tokenId: 2n })).rejects.toMatchObject({ code: "TRANSACTION_REPLACED", reason: "replaced" });
  });

  it("the same call at a higher fee that reverted is reported under the mined hash", async () => {
    await expect(settleSale(clients({ to: auction, input: settle(2n), reverted: true }), instance, { tokenId: 2n })).rejects.toMatchObject({
      code: "TRANSACTION_REVERTED",
      message: expect.stringContaining(mined),
    });
  });

  it("a transaction that was not replaced has one hash", async () => {
    const plain: StreamClients = {
      public: mockChain({
        chainId: instance.chainId,
        pollingInterval: 20,
        contracts: { [auction]: { abi: englishAuctionAbi, functions: { settle: () => undefined } } },
        rpc: minedRpc({ to: auction }),
      }),
      wallet: chainOnlyWallet(instance.chainId),
      sendTransaction: () => Promise.resolve(submitted),
    };
    expect(await settleSale(plain, instance, { tokenId: 2n })).toMatchObject({ hash: submitted, submittedHash: submitted });
  });
});

describe("a wallet that changes network between the check and the hand-over", () => {
  const elsewhere = 31_337;

  it("a site's own sender gets no request when the wallet left the chain during the simulation", async () => {
    let walletChain = instance.chainId;
    const requests: StreamTxRequest[] = [];
    const clients: StreamClients = {
      public: mockChain({
        chainId: instance.chainId,
        contracts: {
          [auction]: {
            abi: englishAuctionAbi,
            functions: {
              // The simulation runs after the first chain check: the wallet switches now.
              settle: () => {
                walletChain = elsewhere;
              },
            },
          },
        },
      }),
      wallet: chainOnlyWallet(() => walletChain),
      sendTransaction: (request) => {
        requests.push(request);
        return Promise.reject(new Error("the sender was asked"));
      },
    };
    await expect(settleSale(clients, instance, { tokenId: 2n })).rejects.toMatchObject({ name: "WrongChainError", code: "WRONG_CHAIN" });
    expect(requests).toEqual([]);
  });

  it("no message is handed over to sign when the wallet left the chain during the deadline read", async () => {
    let walletChain = instance.chainId;
    const requests: StreamSignRequest[] = [];
    const clients: StreamClients = {
      public: mockChain({
        chainId: instance.chainId,
        contracts: {},
        rpc: {
          // The deadline is read after the first chain check: the wallet switches now.
          eth_getBlockByNumber: () => {
            walletChain = elsewhere;
            return mockBlock({ timestamp: BigInt(Math.floor(Date.now() / 1000)) });
          },
        },
      }),
      wallet: chainOnlyWallet(() => walletChain),
      signTypedData: (request) => {
        requests.push(request);
        return Promise.reject(new Error("the signer was asked"));
      },
    };
    const next = { root: testAccount.address, payout: testAccount.address, profileId: hash("01"), profileDocHash: hash("02") };
    await expect(signReplacementAcceptance(clients, instance, { artistId: 5n, next, evidenceHash: hash("03") })).rejects.toMatchObject({ name: "WrongChainError", code: "WRONG_CHAIN" });
    expect(requests).toEqual([]);
  });
});
