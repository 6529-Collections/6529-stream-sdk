// SPDX-License-Identifier: Apache-2.0
import { zeroAddress, type Address } from "viem";
import { describe, expect, it } from "vitest";

import { newArtistId, readSale, readWork, readWorkItem, readWorkMint, readWorkPage, saleId, vaultAddress, ZERO_HASH } from "./helpers/exports.js";
import { instance, vectors } from "./helpers/instance.js";
import { MockBareRevert } from "./helpers/mockChain.js";
import { mockWork, type MockWork } from "./helpers/work.js";
import { testAccount } from "./helpers/wallet.js";

const token = vectors.independent.token as Address;
const registry = instance.addresses.independentRegistry;
const artistId = newArtistId(testAccount.address);

/** `IndependentStreamRegistry.entry` for a contract it never listed: every field zero. */
const neverListed = () => ({ form: 0, partner: zeroAddress, artistId: 0n, templateVersion: 0, codeHash: ZERO_HASH, feeShare: 0, status: 0 });
/** The same listing as the fixture's, with the status the registry answers once the contract or its account is delisted. */
const delisted = () => ({ form: 0, partner: zeroAddress, artistId, templateVersion: 1, codeHash: ZERO_HASH, feeShare: 10_000, status: 2 });

/** The auction's answers for a sale of the fixture's work that runs now, with no bid. */
const running = (mock: { readonly token: Address; readonly tokenId: bigint; readonly item: MockWork["item"] }) => ({
  auction: () => ({
    token: mock.token,
    tokenId: mock.tokenId,
    seller: vaultAddress(instance, mock.item.payees),
    feeShare: 10_000n,
    bidder: zeroAddress,
    recipient: zeroAddress,
    bid: 0n,
    endTime: 2_000_000_000n,
    pausedAt: 0n,
    state: 1,
  }),
  auctionClock: () => [1, 2_000_000_000n, 0n, 0n],
  minimumBid: () => 5n,
  pendingDelivery: () => zeroAddress,
  refusableAt: () => 0n,
});

const asked = (mock: MockWork, to: Address) => mock.calls.filter((call) => call.to.toLowerCase() === to.toLowerCase()).map((call) => call.functionName);

describe("a contract the Independent Stream registry never listed", () => {
  const unlisted = () => mockWork({ token, answers: { registry: { entry: neverListed, isActive: () => false } } });

  it("is refused by readWork with NOT_LISTED, although the contract answers every read of a work", async () => {
    const mock = unlisted();
    const error: unknown = await readWork(mock.client, instance, { token, tokenId: mock.tokenId }).catch((caught: unknown) => caught);
    expect(error).toMatchObject({ name: "StreamSdkError", code: "NOT_LISTED" });
    expect((error as Error).message).toContain(token);
  });

  it("is refused by readWorkMint, readWorkItem, readSale and readWorkPage", async () => {
    const at = { token, tokenId: 1n };
    const options = (mock: MockWork) => ({ logSource: mock.logSource });
    for (const read of [
      (mock: MockWork) => readWorkMint(mock.client, instance, at, options(mock)),
      (mock: MockWork) => readWorkItem(mock.client, instance, at, options(mock)),
      (mock: MockWork) => readSale(mock.client, instance, at),
      (mock: MockWork) => readWorkPage(mock.client, instance, at, options(mock)),
    ]) {
      await expect(read(unlisted())).rejects.toMatchObject({ code: "NOT_LISTED" });
    }
  });

  it("is NOT_LISTED on the page whatever else fails for the address", async () => {
    // The metadata read of such an address can fail first: the page still names the reason.
    const mock = mockWork({
      token,
      answers: {
        registry: { entry: neverListed, isActive: () => false },
        token: {
          tokenURI: () => {
            throw new Error("the node failed");
          },
        },
      },
    });
    await expect(readWorkPage(mock.client, instance, { token, tokenId: 1n }, { logSource: mock.logSource })).rejects.toMatchObject({ code: "NOT_LISTED" });
  });
});

describe("a work of a listed contract", () => {
  const listing = { status: "active", artistId, form: 0, partner: null, feeShare: 10_000, templateVersion: 1 };

  it("reads with its listing", async () => {
    const mock = mockWork({ token });
    const work = await readWork(mock.client, instance, { token, tokenId: mock.tokenId });
    expect(work).toMatchObject({ token, curated: false, itemHash: mock.itemHash });
    expect(work.listing).toEqual(listing);
  });

  it("reads its listing at the block the work is read at", async () => {
    const mock = mockWork({ token });
    await readWork(mock.client, instance, { token, tokenId: mock.tokenId }, { blockNumber: 77n });
    expect(mock.calls.filter((call) => call.functionName === "entry").map((call) => call.block)).toEqual(["0x4d"]);
  });

  it("has a sale that takes bids while the auction serves the contract", async () => {
    const base = mockWork({ token });
    const mock = mockWork({ token, answers: { auction: running(base) } });
    const sale = await readSale(mock.client, instance, { token, tokenId: mock.tokenId });
    expect(sale).toMatchObject({ saleId: saleId(token, mock.tokenId), state: "active", served: true, minimumBid: 5n });
    expect(sale.listing).toEqual(listing);
  });

  it("is on a page whose work and sale both carry the listing", async () => {
    const mock = mockWork({ token });
    const page = await readWorkPage(mock.client, instance, { token, tokenId: mock.tokenId }, { logSource: mock.logSource });
    expect(page.work.listing).toEqual(listing);
    expect(page.sale.listing).toEqual(listing);
    expect(page.sale.served).toBe(true);
    expect(page.sources.work.contract).toBe("IndependentStream6529");
  });
});

describe("a work of a contract that was listed and then delisted", () => {
  const delistedWork = (auction: Record<string, (...args: any[]) => unknown> = {}) => mockWork({ token, answers: { registry: { entry: delisted, isActive: () => false }, auction } });

  it("still reads, and its listing says delisted", async () => {
    const mock = delistedWork();
    const work = await readWork(mock.client, instance, { token, tokenId: mock.tokenId });
    expect(work.listing).toMatchObject({ status: "delisted", artistId });
    expect(await readWorkMint(mock.client, instance, { token, tokenId: mock.tokenId }, { logSource: mock.logSource })).toMatchObject({ contentHash: mock.item.contentHash });
    expect((await readWorkItem(mock.client, instance, { token, tokenId: mock.tokenId }, { logSource: mock.logSource }))?.item).toEqual(mock.item);
  });

  it("has a running sale that takes no bid: the state is the auction's, and no minimum bid is given", async () => {
    const mock = delistedWork(running(mockWork({ token })));
    const sale = await readSale(mock.client, instance, { token, tokenId: mock.tokenId });
    expect(sale).toMatchObject({ state: "active", served: false, minimumBid: null });
    expect(sale.listing).toMatchObject({ status: "delisted" });
  });
});

describe("whether the auction serves a contract", () => {
  const saleOf = async (answers: NonNullable<Parameters<typeof mockWork>[0]>["answers"]) => {
    const mock = mockWork({ token, answers: { auction: running(mockWork({ token })), ...answers } });
    return { mock, sale: await readSale(mock.client, instance, { token, tokenId: mock.tokenId }) };
  };

  it("is what the Independent Stream module answers, also for a listing that reads active", async () => {
    // A template version the network revoked: the listing itself stays active.
    const { sale } = await saleOf({ registry: { isActive: () => false } });
    expect(sale).toMatchObject({ state: "active", served: false, minimumBid: null, listing: { status: "active" } });
  });

  it("is asked of the module the directory names now, as the auction asks it", async () => {
    // The mock chain has no contract at this address: a read that goes there fails and says so.
    const replaced = "0x00000000000000000000000000000000000000A1";
    await expect(saleOf({ directory: { moduleOf: () => replaced } })).rejects.toThrow(/no contract at 0x0{38}a1/i);
  });

  it("is false while the directory names no Independent Stream module", async () => {
    const { mock, sale } = await saleOf({ directory: { moduleOf: () => zeroAddress } });
    expect(sale).toMatchObject({ served: false, minimumBid: null });
    expect(asked(mock, registry)).toEqual(["entry"]);
  });

  it("is not guessed: the read fails when the module does not answer", async () => {
    const failing = saleOf({
      registry: {
        isActive: () => {
          throw new MockBareRevert();
        },
      },
    });
    await expect(failing).rejects.toMatchObject({ name: "ContractFunctionExecutionError" });
  });
});

describe("the curated contract", () => {
  it("has no listing, is always served, and the registry is not asked", async () => {
    const mock = mockWork({ answers: { auction: running(mockWork()) } });
    const work = await readWork(mock.client, instance, { tokenId: mock.tokenId });
    const sale = await readSale(mock.client, instance, { tokenId: mock.tokenId });
    expect(work.listing).toBeNull();
    expect(sale).toMatchObject({ listing: null, served: true, minimumBid: 5n });
    expect(asked(mock, registry)).toEqual([]);
    expect(asked(mock, instance.addresses.streamDirectory)).toEqual([]);
  });
});
