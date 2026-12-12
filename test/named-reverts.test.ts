// SPDX-License-Identifier: Apache-2.0
import { BaseError, zeroAddress, type Abi, type Address, type Hex, type PublicClient } from "viem";
import { describe, expect, it } from "vitest";

import { accessManagerAbi } from "../src/generated/abis/AccessManager.js";
import { englishAuctionAbi } from "../src/generated/abis/EnglishAuction.js";
import { statementLogAbi } from "../src/generated/abis/StatementLog.js";
import { streamDirectory6529Abi } from "../src/generated/abis/StreamDirectory6529.js";
import { streamWorkFacts6529Abi } from "../src/generated/abis/StreamWorkFacts6529.js";
import { uniformEditionAuctionAbi } from "../src/generated/abis/UniformEditionAuction.js";
import {
  accountsAbiForTests,
  contentStoreAbiForTests,
  deployIndependentContract,
  isContractRevert,
  isFileRegistered,
  openCuratedEditionSale,
  openIndependentEditionSale,
  openRecord,
  orOnRevert,
  readAccount,
  readAccountOf,
  readEditionBid,
  readEditionSale,
  readNetwork,
  readPendingChange,
  readRoyaltyVault,
  readSale,
  readSplit,
  readStatements,
  readWork,
  saleId,
  ZERO_HASH,
  type StreamClients,
} from "./helpers/exports.js";
import { instance } from "./helpers/instance.js";
import { MockBareRevert, MockRevert, mockChain, type MockContract } from "./helpers/mockChain.js";
import { chainOnlyWallet, testAccount } from "./helpers/wallet.js";
import { mockWork } from "./helpers/work.js";

/**
 * A read answers its fallback for the one error the contract names for that case. A revert
 * the node gives no data for, or one with another name, does not say what that error says: it
 * is thrown. A node also answers an internal failure in the shape of a revert with no data.
 */

const a = instance.addresses;
const hash = (byte: string): Hex => `0x${byte.repeat(32)}`;
const bare = () => {
  throw new MockBareRevert();
};
const named = (errorName: string, args: readonly unknown[] = []) => () => {
  throw new MockRevert(errorName, args);
};
/** What viem throws for a call the chain did not answer: the read's own error, not a value. */
const thrown = { name: "ContractFunctionExecutionError" };
const chain = (contracts: Record<Address, MockContract>): PublicClient => mockChain({ chainId: instance.chainId, contracts });
const one = (address: Address, abi: Abi, functions: MockContract["functions"]) => chain({ [address]: { abi, functions } });

describe("orOnRevert and isContractRevert take several error names", () => {
  const revert = (errorName: string) =>
    one(a.englishAuction, englishAuctionAbi, { refusableAt: named(errorName, [1n]) }).readContract({ address: a.englishAuction, abi: englishAuctionAbi, functionName: "refusableAt", args: [1n] });

  it("answer the fallback for any of the names, and throw every other revert", async () => {
    const names = ["UnknownSale", "SaleNotRefusable"] as const;
    expect(await orOnRevert(revert("UnknownSale"), 0n, names)).toBe(0n);
    expect(await orOnRevert(revert("SaleNotRefusable"), 0n, names)).toBe(0n);
    await expect(orOnRevert(revert("SalePaused"), 0n, names)).rejects.toMatchObject(thrown);
    const error: unknown = await revert("SaleNotRefusable").catch((caught: unknown) => caught);
    expect(isContractRevert(error, names)).toBe(true);
    expect(isContractRevert(error, ["UnknownSale"])).toBe(false);
    expect(isContractRevert(error, [])).toBe(false);
  });
});

describe("the sale of a work", () => {
  const active = { token: a.stream, tokenId: 1n, seller: zeroAddress, feeShare: 0n, bidder: zeroAddress, recipient: zeroAddress, bid: 0n, endTime: 9n, pausedAt: 0n, state: 1 };
  const running = { auction: () => active, auctionClock: () => [1, 9n, 0n, 0n], minimumBid: () => 5n, pendingDelivery: () => zeroAddress, refusableAt: named("SaleNotRefusable", [1n]) };
  const read = (auction: Record<string, (...args: any[]) => unknown>) => readSale(mockWork({ answers: { auction } }).client, instance, { tokenId: 1n });

  it("has no sale only when the auction says UnknownSale", async () => {
    const id = saleId(a.stream, 1n);
    const unknown = { auction: named("UnknownSale", [id]), auctionClock: named("UnknownSale", [id]), minimumBid: named("UnknownSale", [id]), refusableAt: named("UnknownSale", [id]), pendingDelivery: () => zeroAddress };
    expect(await read(unknown)).toMatchObject({ state: "none", minimumBid: null, refusableAt: 0n, pendingDelivery: null });
    await expect(read({ ...unknown, auction: bare })).rejects.toMatchObject(thrown);
    await expect(read({ ...unknown, auctionClock: named("SalePaused") })).rejects.toMatchObject(thrown);
  });

  it("does not hide a failed read of the minimum bid, the pending delivery or the refusal time", async () => {
    expect(await read(running)).toMatchObject({ state: "active", minimumBid: 5n, refusableAt: 0n });
    await expect(read({ ...running, minimumBid: bare })).rejects.toMatchObject(thrown);
    await expect(read({ ...running, pendingDelivery: bare })).rejects.toMatchObject(thrown);
    await expect(read({ ...running, refusableAt: bare })).rejects.toMatchObject(thrown);
    await expect(read({ ...running, refusableAt: named("SalePaused") })).rejects.toMatchObject(thrown);
  });

  it("a royalty vault is not read as having no sale when the auction's answer fails", async () => {
    const vault = (auction: Record<string, (...args: any[]) => unknown>) => {
      const mock = mockWork({ answers: { auction } });
      return readRoyaltyVault(mock.client, instance, { tokenId: 1n }, { logSource: mock.logSource });
    };
    expect(await vault({ auction: named("UnknownSale", [1n]) })).toMatchObject({ split: null });
    await expect(vault({ auction: bare })).rejects.toMatchObject(thrown);
  });
});

describe("an artist account", () => {
  const identity = { root: testAccount.address, payout: testAccount.address, profileId: hash("51"), profileDocHash: hash("52") };
  const accounts = (functions: MockContract["functions"]) => one(a.accounts, accountsAbiForTests, functions);
  const known = { artist: () => [identity, 0], activeAuthorityOf: () => testAccount.address, payoutAddress: () => testAccount.address, changeNonce: () => 0n };

  it("readAccount answers null only for UnknownArtist", async () => {
    expect(await readAccount(accounts(known), instance, 7n)).toMatchObject({ artistId: 7n });
    expect(await readAccount(accounts({ ...known, artist: named("UnknownArtist", [7n]) }), instance, 7n)).toBeNull();
    await expect(readAccount(accounts({ ...known, artist: bare }), instance, 7n)).rejects.toMatchObject(thrown);
  });

  it("readWork names no artist only for UnknownArtist", async () => {
    const work = (artist: () => unknown) => readWork(mockWork({ answers: { accounts: { artist } } }).client, instance, { tokenId: 1n });
    expect((await work(named("UnknownArtist", [7n]))).artist).toBeNull();
    await expect(work(bare)).rejects.toMatchObject(thrown);
  });

  it("readSplit reads an unknown account from the answers the module gives for one, and hides no failure", async () => {
    const mock = mockWork();
    const split = (answers: Record<string, (...args: any[]) => unknown>) => readSplit(mockWork({ answers: { accounts: answers } }).client, instance, mock.item.payees);
    // The module answers the zero address for the payout of an account it does not know, and UnknownArtist for its identity.
    const unknown = await split({ payoutAddress: () => zeroAddress, artist: named("UnknownArtist", [7n]) });
    expect(unknown.payees[0]).toMatchObject({ paidTo: null, paused: null, heldFor: null });
    await expect(split({ payoutAddress: bare })).rejects.toMatchObject(thrown);
    await expect(split({ artist: bare })).rejects.toMatchObject(thrown);
  });

  it("readAccountOf and a deployment do not read a failed isWallet as no", async () => {
    const failing = accounts({ artistIdOf: () => 7n, isWallet: bare });
    await expect(readAccountOf(failing, instance, testAccount.address)).rejects.toMatchObject(thrown);
    const clients: StreamClients = { public: accounts({ artistIdOf: () => 0n, isWallet: bare }), wallet: chainOnlyWallet(instance.chainId) };
    await expect(deployIndependentContract(clients, instance, { name: "A", symbol: "A", artistId: 7n })).rejects.toMatchObject(thrown);
    // The module's own answer for a wallet that does not act for the account is false.
    const refusing: StreamClients = { public: accounts({ artistIdOf: () => 0n, isWallet: () => false }), wallet: chainOnlyWallet(instance.chainId) };
    await expect(deployIndependentContract(refusing, instance, { name: "A", symbol: "A", artistId: 7n })).rejects.toMatchObject({ code: "INVALID_INPUT" });
  });

  it("readPendingChange does not read a failed read as no change", async () => {
    const none = { kind: 0, executableAt: 0, contestedAt: 0, next: identity, evidenceHash: ZERO_HASH, priorOutcome: ZERO_HASH };
    expect(await readPendingChange(accounts({ pendingChange: () => none }), instance, 7n)).toBeNull();
    expect(await readPendingChange(accounts({ pendingChange: () => ({ ...none, kind: 1, executableAt: 5 }) }), instance, 7n)).toMatchObject({ kind: "own", executableAt: 5 });
    await expect(readPendingChange(accounts({ pendingChange: bare }), instance, 7n)).rejects.toMatchObject(thrown);
  });
});

describe("a file and a record", () => {
  it("isFileRegistered says no only for ContentFileUnknown", async () => {
    const store = (fileInfo: () => unknown) => one(a.contentStore, contentStoreAbiForTests, { fileInfo });
    const info = { sha256Hash: hash("01"), length: 1n, chunkCount: 1n, encoding: 0, mimeType: "text/plain", digestKind: 0 };
    expect(await isFileRegistered(store(() => info), instance, hash("aa"))).toBe(true);
    expect(await isFileRegistered(store(named("ContentFileUnknown", [hash("aa")])), instance, hash("aa"))).toBe(false);
    await expect(isFileRegistered(store(bare), instance, hash("aa"))).rejects.toMatchObject(thrown);
  });

  it("openRecord reads only NotOnChainComplete as files that are not all stored yet", async () => {
    const mock = mockWork();
    const facts = { recordFileId: hash("00"), licenseTextFileId: hash("00"), renderer: zeroAddress, opened: true, finalized: false, onChainComplete: false, licenseLocked: false, repinLocked: false, rendererCodeHash: hash("00"), licenseId: "", media: [] };
    const open = (markOnChainComplete: () => unknown) =>
      openRecord({ public: one(a.workFacts, streamWorkFacts6529Abi, { factsOf: () => facts, markOnChainComplete }), wallet: chainOnlyWallet(instance.chainId) }, instance, { tokenId: 1n, item: mock.item, media: [] });
    expect(await open(named("NotOnChainComplete", [a.stream, 1n]))).toEqual({ opened: null, completed: null, onChainComplete: false });
    await expect(open(named("RecordNotOpen", [a.stream, 1n]))).rejects.toMatchObject(thrown);
    await expect(open(bare)).rejects.toMatchObject(thrown);
  });
});

describe("an edition sale", () => {
  const id = saleId(a.streamEditions, 1n);
  const terms = { basePrice: 1n, stepsPerDecade: 10, stepCount: 20, marginShare: 0, softWindow: 60, maxExtension: 600 };
  const open = { token: a.streamEditions, id: 1n, master: a.stream, oneOfOneSaleId: 2n, status: 1, maxCount: 0, terms, seller: zeroAddress, feeRecipient: zeroAddress, feeShare: 0, openedAt: 1n, bidCount: 0, liveUnits: 0, lowStep: 0, highStep: 0 };
  const answers = {
    auction: () => open,
    paused: () => false,
    endTimes: () => ({ oneOfOneEnd: 1n, closeAt: 2n, softEnd: 3n, endTime: 4n, backstop: 5n, oneOfOneState: 1, biddingOpen: true }),
    clearing: () => ({ count: 0n, step: 0n, price: 0n, revenue: 0n, networkFee: 0n, bestRevenue: 0n, rationed: false, cutUnits: 0n, unitsAtStep: 0n, cutoff: 0n }),
    ladder: () => [1n, 2n],
    stepTotals: () => [0n, []],
    abandonable: () => [false, 0n],
  };
  const auction = (functions: MockContract["functions"]) => one(a.editionAuction, uniformEditionAuctionAbi, functions);

  it("is not opened only when the auction says UnknownAuction", async () => {
    expect(await readEditionSale(auction(answers), instance, { tokenId: 1n })).toMatchObject({ status: "open", clearing: null });
    expect(await readEditionSale(auction({ ...answers, auction: named("UnknownAuction", [id]) }), instance, { tokenId: 1n })).toMatchObject({ status: "notOpened" });
    await expect(readEditionSale(auction({ ...answers, auction: bare }), instance, { tokenId: 1n })).rejects.toMatchObject(thrown);
  });

  it("does not read a failed clearing as no result", async () => {
    await expect(readEditionSale(auction({ ...answers, clearing: bare }), instance, { tokenId: 1n })).rejects.toMatchObject(thrown);
  });

  it("a bid is gone only when the auction says UnknownBid", async () => {
    const venue = { auction: a.editionAuction };
    expect(await readEditionBid(auction({ bidOf: named("UnknownBid", [id, 3n]) }), instance, venue, id, 3n)).toBeNull();
    await expect(readEditionBid(auction({ bidOf: bare }), instance, venue, id, 3n)).rejects.toMatchObject(thrown);
  });

  it("is not opened a second time because the read of the sale failed", async () => {
    const mock = mockWork();
    const sent: string[] = [];
    const clients = (address: Address): StreamClients => ({
      // `open` itself would pass: only the failed read stands between the action and a transaction.
      public: one(address, uniformEditionAuctionAbi, { auction: bare, open: () => 0n }),
      wallet: chainOnlyWallet(instance.chainId),
      sendTransaction: (request) => {
        sent.push(request.functionName);
        return Promise.reject(new Error("the sender was asked"));
      },
    });
    await expect(openCuratedEditionSale(clients(a.editionAuction), instance, { tokenId: 1n, item: mock.item, packageRoot: hash("aa"), proof: [] })).rejects.toMatchObject(thrown);
    await expect(openIndependentEditionSale(clients(a.independentEditionAuction), instance, { editions: a.streamEditions, tokenId: 1n, item: mock.item })).rejects.toMatchObject(thrown);
    expect(sent).toEqual([]);
  });
});

describe("statements and modules", () => {
  it("readStatements does not read a failed dispute-outcome read as no outcome", async () => {
    // The log fails closed for a token whose item it cannot read, so that the failure never passes for "no outcome".
    const log = (latestDisputeOutcome: () => unknown) => one(a.statementLog, statementLogAbi, { chainOf: () => [0n, ZERO_HASH], latestDisputeOutcome });
    const options = { logSource: () => Promise.resolve([] as never) };
    expect(await readStatements(log(() => ZERO_HASH), instance, { token: a.stream, id: 1n }, options)).toMatchObject({ latestDisputeOutcome: null });
    await expect(readStatements(log(named("BoundedCallFailed", [a.stream])), instance, { token: a.stream, id: 1n }, options)).rejects.toMatchObject(thrown);
  });

  it("readNetwork does not read a failed module read as an empty slot", async () => {
    const slots = (moduleOf: () => unknown): MockContract => ({ abi: streamDirectory6529Abi, functions: { moduleOf, pendingModule: () => ({ module: zeroAddress, readyAt: 0 }) } });
    const failing = chain({ [a.stream]: slots(bare), [a.streamEditions]: slots(bare), [a.streamDirectory]: slots(bare), [a.accessManager]: { abi: accessManagerAbi, functions: {} } });
    const error: unknown = await readNetwork(failing, instance, { discoverHolders: false }).catch((caught: unknown) => caught);
    expect(error).toMatchObject(thrown);
    expect(error instanceof BaseError && error.message).toContain("moduleOf");
  });
});
