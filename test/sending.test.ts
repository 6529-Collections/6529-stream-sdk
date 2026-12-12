// SPDX-License-Identifier: Apache-2.0
import { encodeFunctionData, toHex, zeroAddress, type Address, type Hex } from "viem";
import { describe, expect, it } from "vitest";

import {
  CHUNK_SIZE,
  EDITION_STATUS,
  attestFileComplete,
  contentStoreAbiForTests,
  describeError,
  isStreamSdkError,
  openRecord,
  prepareFile,
  saleId,
  settleEditionSale,
  settleSale,
  signReplacementAcceptance,
  storeFile,
  type StreamClients,
  type StreamSignRequest,
  type StreamTxRequest,
} from "./helpers/exports.js";
import { instance } from "./helpers/instance.js";
import { minedRpc, rpcReceipt, rpcTransaction } from "./helpers/mined.js";
import { MockRevert, mockBlock, mockChain, type MockCall } from "./helpers/mockChain.js";
import { chainOnlyWallet, testAccount } from "./helpers/wallet.js";
import { mockWork } from "./helpers/work.js";
import { englishAuctionAbi } from "../src/generated/abis/EnglishAuction.js";
import { streamWorkFacts6529Abi } from "../src/generated/abis/StreamWorkFacts6529.js";
import { uniformEditionAuctionAbi } from "../src/generated/abis/UniformEditionAuction.js";

const hash = (byte: string): Hex => `0x${byte.repeat(32)}`;
const store = instance.addresses.contentStore;
const auction = instance.addresses.englishAuction;
const editionAuction = instance.addresses.editionAuction;
/** An edition sale as `UniformEditionAuction.auction` answers it, in the status given. */
const editionSale = (status: number) => ({
  token: instance.addresses.streamEditions,
  id: 2n,
  master: instance.addresses.stream,
  oneOfOneSaleId: 1n,
  status,
  maxCount: 5,
  terms: { basePrice: 1n, stepsPerDecade: 1, stepCount: 1, marginShare: 0, softWindow: 0, maxExtension: 0 },
  seller: testAccount.address,
  feeRecipient: testAccount.address,
  feeShare: 0,
  openedAt: 1n,
  bidCount: 3,
  liveUnits: 3,
  lowStep: 0,
  highStep: 0,
});

describe("attesting that a file is complete", () => {
  const fileId = hash("f1");
  /**
   * A content store that holds every chunk of one file of `chunkCount` chunks, so `isComplete`
   * is true from the start, and whose attested prefix moves only when `attestComplete` is sent.
   */
  const setup = (chunkCount: bigint, attested: bigint) => {
    const state = { attested, sent: [] as bigint[], calls: [] as MockCall[] };
    const clients: StreamClients = {
      public: mockChain({
        chainId: instance.chainId,
        pollingInterval: 20,
        calls: state.calls,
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

  it("reads the prefix after a send at the block of its receipt, not from a node that is behind", async () => {
    const { state, clients } = setup(5n, 1n);
    await attestFileComplete(clients, instance, { fileId, chunksPerCall: 2 });
    const prefixReads = state.calls.filter((call) => call.functionName === "completeThrough").map((call) => call.block);
    // The first read is before any send; each later one follows a receipt in block 16.
    expect(prefixReads).toEqual(["latest", "0x10", "0x10"]);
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

describe("an action of several transactions that stops part way", () => {
  /** A wallet's refusal, as a provider reports it (EIP-1193 code 4001). */
  const declined = () => Object.assign(new Error("User rejected the request."), { code: 4001 });
  /** A sender that answers `0x0101...`, `0x0202...` for its first `succeed` requests and declines the next. */
  const sender = (succeed: number, asked: string[]) => (request: StreamTxRequest) => {
    asked.push(request.functionName);
    return asked.length <= succeed ? Promise.resolve(hash(`${asked.length}`.padStart(2, "0"))) : Promise.reject(declined());
  };
  // Two chunks that differ, so that neither write is skipped as stored already.
  const file = prepareFile(Uint8Array.from({ length: CHUNK_SIZE + 10 }, (_, index) => (index < CHUNK_SIZE ? 1 : 2)), "application/octet-stream");
  const storing = (succeed: number, asked: string[]): StreamClients => ({
    public: mockChain({
      chainId: instance.chainId,
      pollingInterval: 20,
      contracts: {
        [store]: {
          abi: contentStoreAbiForTests,
          functions: {
            chunkPointer: () => zeroAddress,
            writeChunk: () => [hash("00"), testAccount.address],
            fileInfo: (id: Hex) => {
              throw new MockRevert("ContentFileUnknown", [id]);
            },
            registerManifest: () => file.fileId,
          },
        },
      },
      rpc: minedRpc({ to: store }),
    }),
    wallet: chainOnlyWallet(instance.chainId),
    sendTransaction: sender(succeed, asked),
  });

  it("storeFile keeps the hash of the chunk it wrote when the wallet declines the next one", async () => {
    const asked: string[] = [];
    const failure = await storeFile(storing(1, asked), instance, file).then(
      () => null,
      (error: unknown) => error
    );
    expect(asked).toEqual(["writeChunk", "writeChunk"]);
    expect(failure).toMatchObject({
      name: "IncompleteActionError",
      code: "ACTION_INCOMPLETE",
      action: "storeFile",
      transactions: [hash("01")],
      failedStep: "writeChunk",
      context: { fileId: file.fileId, chunkIndex: 1 },
    });
    // The wallet's own error is kept, and the library's description still reads through to it.
    expect((failure as Error).cause).toMatchObject({ code: 4001 });
    expect(describeError(failure)).toMatchObject({ code: "ACTION_INCOMPLETE", userRejected: true });
    expect(isStreamSdkError(failure, "ACTION_INCOMPLETE")).toBe(true);
  });

  it("storeFile keeps both chunk hashes when the manifest's registration fails", async () => {
    const asked: string[] = [];
    await expect(storeFile(storing(2, asked), instance, file)).rejects.toMatchObject({
      code: "ACTION_INCOMPLETE",
      transactions: [hash("01"), hash("02")],
      failedStep: "registerManifest",
      context: { fileId: file.fileId, chunkIndex: null },
    });
    expect(asked).toEqual(["writeChunk", "writeChunk", "registerManifest"]);
  });

  it("an action that fails at its first transaction throws that failure itself", async () => {
    await expect(storeFile(storing(0, []), instance, file)).rejects.toMatchObject({ code: 4001 });
  });

  it("settleEditionSale keeps the settlement it sent when the next one fails", async () => {
    const asked: string[] = [];
    const sale = editionSale(EDITION_STATUS.SETTLING);
    const clients: StreamClients = {
      public: mockChain({
        chainId: instance.chainId,
        pollingInterval: 20,
        contracts: { [editionAuction]: { abi: uniformEditionAuctionAbi, functions: { auction: () => sale, settlementOrderFor: () => [1n, 2n], settle: () => false } } },
        rpc: minedRpc({ to: editionAuction }),
      }),
      wallet: chainOnlyWallet(instance.chainId),
      sendTransaction: sender(1, asked),
    };
    await expect(settleEditionSale(clients, instance, { auction: editionAuction, saleId: 9n })).rejects.toMatchObject({
      code: "ACTION_INCOMPLETE",
      action: "settleEditionSale",
      transactions: [hash("01")],
      failedStep: "settle",
      context: { saleId: 9n },
    });
    expect(asked).toEqual(["settle", "settle"]);
  });

  it("attestFileComplete keeps the attestation it sent when the next one fails", async () => {
    const asked: string[] = [];
    const fileId = hash("f1");
    let attested = 0n;
    const clients: StreamClients = {
      public: mockChain({
        chainId: instance.chainId,
        pollingInterval: 20,
        contracts: {
          [store]: {
            abi: contentStoreAbiForTests,
            functions: {
              fileInfo: () => ({ sha256Hash: hash("aa"), length: 4n * BigInt(CHUNK_SIZE), chunkCount: 4n, encoding: 0, mimeType: "image/png", digestKind: 0 }),
              completeThrough: () => attested,
              attestComplete: () => false,
            },
          },
        },
        rpc: minedRpc({ to: store }),
      }),
      wallet: chainOnlyWallet(instance.chainId),
      sendTransaction: (request) => {
        const answer = sender(1, asked)(request);
        if (asked.length === 1) attested = 2n;
        return answer;
      },
    };
    await expect(attestFileComplete(clients, instance, { fileId, chunksPerCall: 2 })).rejects.toMatchObject({
      code: "ACTION_INCOMPLETE",
      action: "attestFileComplete",
      transactions: [hash("01")],
      failedStep: "attestComplete",
      context: { fileId, completeThrough: 2n, chunkCount: 4n },
    });
  });
});

describe("being told of each transaction as it is submitted", () => {
  const submitted = hash("5e");
  const chain = (reverted: boolean) =>
    mockChain({
      chainId: instance.chainId,
      pollingInterval: 20,
      contracts: { [auction]: { abi: englishAuctionAbi, functions: { settle: () => undefined } } },
      rpc: {
        ...minedRpc({ to: auction }),
        ...(reverted ? { eth_getTransactionReceipt: ([asked]: [Hex]) => rpcReceipt(asked, { to: auction, reverted: true }) } : {}),
      },
    });

  it("onTransactionSubmitted gets the hash and the request before the receipt is waited for, also when the transaction then fails", async () => {
    const told: { hash: Hex; functionName: string }[] = [];
    const clients: StreamClients = {
      public: chain(true),
      wallet: chainOnlyWallet(instance.chainId),
      sendTransaction: () => Promise.resolve(submitted),
      onTransactionSubmitted: ({ hash: sentHash, request }) => {
        told.push({ hash: sentHash, functionName: request.functionName });
      },
    };
    await expect(settleSale(clients, instance, { tokenId: 2n })).rejects.toMatchObject({ code: "TRANSACTION_REVERTED" });
    expect(told).toEqual([{ hash: submitted, functionName: "settle" }]);
  });

  it("an error thrown by onTransactionSubmitted does not stop the wait for a transaction already sent", async () => {
    const clients: StreamClients = {
      public: chain(false),
      wallet: chainOnlyWallet(instance.chainId),
      sendTransaction: () => Promise.resolve(submitted),
      onTransactionSubmitted: () => {
        throw new Error("the site's own record failed");
      },
    };
    expect((await settleSale(clients, instance, { tokenId: 2n })).hash).toBe(submitted);
  });

  it("a listener that answers a promise is not waited for, and its rejection is ignored the same way", async () => {
    const unhandled: unknown[] = [];
    const note = (reason: unknown): void => {
      unhandled.push(reason);
    };
    process.on("unhandledRejection", note);
    try {
      const clients: StreamClients = {
        public: chain(false),
        wallet: chainOnlyWallet(instance.chainId),
        sendTransaction: () => Promise.resolve(submitted),
        onTransactionSubmitted: async () => {
          await Promise.resolve();
          throw new Error("the record of the site failed later");
        },
      };
      expect((await settleSale(clients, instance, { tokenId: 2n })).hash).toBe(submitted);
      // A rejection nobody handles is reported once the event loop has turned.
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(unhandled).toEqual([]);
    } finally {
      process.off("unhandledRejection", note);
    }
  });
});

describe("settleEditionSale on another chain", () => {
  it("is refused before the sale is read, also when nothing would be sent", async () => {
    const asked: string[] = [];
    // A local chain that has a settled sale at the same address: the read alone would answer "settled".
    const clients: StreamClients = {
      public: mockChain({
        chainId: 31_337,
        contracts: {
          [editionAuction]: {
            abi: uniformEditionAuctionAbi,
            functions: {
              auction: () => {
                asked.push("auction");
                return editionSale(EDITION_STATUS.SETTLED);
              },
            },
          },
        },
      }),
      wallet: chainOnlyWallet(instance.chainId),
    };
    await expect(settleEditionSale(clients, instance, { auction: editionAuction, saleId: 9n })).rejects.toMatchObject({ name: "WrongChainError", code: "WRONG_CHAIN" });
    expect(asked).toEqual([]);
  });
});

describe("whether a work's record is complete on chain after openRecord", () => {
  const facts = instance.addresses.workFacts;
  const item = mockWork().item;
  const media = [{ fileId: item.contentHash, sha256Hash: item.contentHash, role: 0 }];
  /** An open record, complete or not, whose files are all stored (`completable`) or not. */
  const setup = (state: { complete: boolean; completable: boolean }) => {
    const asked: string[] = [];
    const record = () => ({
      recordFileId: hash("31"),
      licenseTextFileId: hash("32"),
      renderer: zeroAddress,
      opened: true,
      finalized: false,
      onChainComplete: state.complete,
      licenseLocked: false,
      repinLocked: false,
      rendererCodeHash: hash("00"),
      licenseId: "CC0-1.0",
      media: [],
    });
    const clients: StreamClients = {
      public: mockChain({
        chainId: instance.chainId,
        pollingInterval: 20,
        contracts: {
          [facts]: {
            abi: streamWorkFacts6529Abi,
            functions: {
              factsOf: record,
              markOnChainComplete: () => {
                if (!state.completable) throw new MockRevert("NotOnChainComplete", [instance.addresses.stream, 1n]);
              },
            },
          },
        },
        rpc: minedRpc({ to: facts }),
      }),
      wallet: chainOnlyWallet(instance.chainId),
      sendTransaction: (request) => {
        asked.push(request.functionName);
        state.complete = true;
        return Promise.resolve(hash("0c"));
      },
    };
    return { asked, read: () => openRecord(clients, instance, { tokenId: 1n, item, media }) };
  };

  it("a record that was complete already: nothing is sent, and the result says it is complete", async () => {
    const { asked, read } = setup({ complete: true, completable: true });
    expect(await read()).toEqual({ opened: null, completed: null, onChainComplete: true });
    expect(asked).toEqual([]);
  });

  it("a record whose files are not all stored yet: nothing is sent, and the result says it is not complete", async () => {
    const { asked, read } = setup({ complete: false, completable: false });
    expect(await read()).toEqual({ opened: null, completed: null, onChainComplete: false });
    expect(asked).toEqual([]);
  });

  it("a record that can be completed: the transaction is sent, and the result says it is complete", async () => {
    const { asked, read } = setup({ complete: false, completable: true });
    expect(await read()).toMatchObject({ opened: null, completed: { hash: hash("0c") }, onChainComplete: true });
    expect(asked).toEqual(["markOnChainComplete"]);
  });
});
