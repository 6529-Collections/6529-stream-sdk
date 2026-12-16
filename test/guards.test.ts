// SPDX-License-Identifier: Apache-2.0
import { decodeAbiParameters, encodeFunctionData, getAddress, toHex, zeroAddress, type Address, type Hex } from "viem";
import { describe, expect, it } from "vitest";

import {
  CURRENCY_DEFAULT,
  FILE_ROLE,
  FlowError,
  ITEM_KIND,
  PACKAGE_ITEM_ABI,
  SALE_KIND,
  UnsupportedChainError,
  WrongChainError,
  ZERO_HASH,
  accountsAbiForTests,
  approveIndependentItem,
  artistIdAddress,
  assertInstanceChain,
  buildItem,
  canRelease,
  canonicalPayees,
  cc0License,
  chainDeadline,
  contractAt,
  decodeStartCalldata,
  displayAdvice,
  itemHash,
  itemProblems,
  mediaHash,
  newArtistId,
  parseRecord,
  prepareFile,
  readArtistId,
  readIndependentApproval,
  readMintedToken,
  royaltyPayees,
  signIndependentConsent,
  streamAbiForTests,
  type StreamClients,
} from "./helpers/exports.js";
import { instance, vectors } from "./helpers/instance.js";
import { MockBareRevert, MockRevert, mockChain } from "./helpers/mockChain.js";
import { chainOnlyWallet } from "./helpers/wallet.js";
import { englishAuctionAbi } from "../src/generated/abis/EnglishAuction.js";
import { independentStreamRegistryAbi } from "../src/generated/abis/IndependentStreamRegistry.js";
import { saleStarterAbi } from "../src/generated/abis/SaleStarter.js";

const protocol = instance.protocol;
const artist = vectors.independent.artist as Address;
const other = vectors.accounts.next.root as Address;
const hash = (byte: string): Hex => `0x${byte.repeat(32)}`;

/** What each instance of this release is, typed here by hand from the contracts repository's Sepolia page (deployments/11155111/README.md). */
const KNOWN: Record<string, { record: string; startBlock: bigint; stream: Address; accessManager: Address; openGate: Address }> = {
  "sepolia-r13": {
    record: "deployments/11155111/core-1797299760.json",
    startBlock: 12_339_773n,
    stream: "0x44eDf7d0424D3692A31884313B38984A8F06dA8D",
    accessManager: "0x5ebF31e0756Ab0103e90acC1701Cbd3E2311313c",
    openGate: "0xDfDEd5612aA00386Ed824EdB4F9f731572E4B77A",
  },
};

describe("the generated instance", () => {
  it("is the Sepolia instance its name says, from its deployment record", () => {
    const known = KNOWN[instance.name];
    expect(known, instance.name).toBeDefined();
    expect(instance.chainId).toBe(11_155_111);
    expect(instance.record).toBe(known?.record);
    expect(instance.startBlock).toBe(known?.startBlock);
    expect(instance.addresses.stream).toBe(known?.stream);
    expect(instance.addresses.accessManager).toBe(known?.accessManager);
    expect(instance.openGate).toBe(known?.openGate);
    expect(instance.sourceCommit).toMatch(/^[0-9a-f]{40}$/);
    expect(instance.openGate).not.toBeNull();
    const addresses = Object.values(instance.addresses);
    expect(new Set(addresses.map((address) => address.toLowerCase())).size).toBe(addresses.length);
    // Every address the library uses is a contract of the record, with a source file at the source commit.
    for (const address of addresses) {
      const deployed = contractAt(instance, address);
      expect(deployed, address).not.toBeNull();
      expect(deployed?.sourceUrl).toContain(`/blob/${instance.sourceCommit}/${deployed?.source ?? ""}`);
    }
    expect(contractAt(instance, instance.addresses.splitLedger)).toMatchObject({ name: "SplitFactory", contract: "SplitLedger" });
    expect(contractAt(instance, instance.addresses.museumVault)?.contract).toBe("GovernedVault");
    expect(contractAt(instance, vectors.independent.artist)).toBeNull();
  });
});

describe("the chain guard", () => {
  it("passes on the instance's chain and refuses another", async () => {
    await expect(assertInstanceChain(mockChain({ chainId: 11_155_111, contracts: {} }), instance)).resolves.toBeUndefined();
    await expect(assertInstanceChain(mockChain({ chainId: 1, contracts: {} }), instance)).rejects.toBeInstanceOf(WrongChainError);
    await expect(assertInstanceChain(mockChain({ chainId: 8453, contracts: {} }), instance)).rejects.toBeInstanceOf(WrongChainError);
  });

  it("refuses an instance that claims to be on mainnet, whatever the client says", async () => {
    const mainnet = { ...instance, chainId: 1 };
    await expect(assertInstanceChain(mockChain({ chainId: 1, contracts: {} }), mainnet)).rejects.toBeInstanceOf(UnsupportedChainError);
  });

  it("asks a client with an account every time, because a wallet can switch network", async () => {
    let chainId = 11_155_111;
    const base = mockChain({ chainId: () => chainId, contracts: {} });
    const walletLike = { ...base, account: { address: artist, type: "json-rpc" as const } };
    await expect(assertInstanceChain(walletLike, instance)).resolves.toBeUndefined();
    await expect(assertInstanceChain(base, instance)).resolves.toBeUndefined();
    chainId = 1;
    await expect(assertInstanceChain(walletLike, instance)).rejects.toBeInstanceOf(WrongChainError);
    // A client without an account reads through a fixed RPC: its answer is remembered.
    await expect(assertInstanceChain(base, instance)).resolves.toBeUndefined();
  });

  it("stops a read before it reaches a contract on the wrong chain", async () => {
    const wrong = mockChain({ chainId: 1, contracts: {} });
    await expect(readArtistId(wrong, instance, artist)).rejects.toBeInstanceOf(WrongChainError);
  });
});

describe("deadlines", () => {
  it("come from the latest block, not from the computer's clock", async () => {
    const now = BigInt(Math.floor(Date.now() / 1000));
    // A chain a few minutes off this computer's clock: the chain's time is used.
    const client = mockChain({ chainId: instance.chainId, timestamp: now - 300n, contracts: {} });
    expect(await chainDeadline(client, 3_600)).toBe(now - 300n + 3_600n);
    await expect(chainDeadline(client, 0)).rejects.toThrow(RangeError);
    await expect(chainDeadline(client, 1.5)).rejects.toThrow(RangeError);
  });

  it("are refused when the RPC's clock is far from this computer's, so a signature cannot be stretched", async () => {
    const now = BigInt(Math.floor(Date.now() / 1000));
    const future = mockChain({ chainId: instance.chainId, timestamp: now + 10n * 365n * 86_400n, contracts: {} });
    await expect(chainDeadline(future, 3_600)).rejects.toMatchObject({ code: "CLOCK_MISMATCH" });
    const past = mockChain({ chainId: instance.chainId, timestamp: 1_234_567n, contracts: {} });
    await expect(chainDeadline(past, 3_600)).rejects.toMatchObject({ code: "CLOCK_MISMATCH" });
    expect(await chainDeadline(past, 3_600, { allowClockDifference: true })).toBe(1_234_567n + 3_600n);
  });
});

describe("artist IDs", () => {
  const accounts = (stored: bigint) =>
    mockChain({
      chainId: instance.chainId,
      contracts: { [instance.addresses.accounts]: { abi: accountsAbiForTests, functions: { artistIdOf: () => stored } } },
    });

  it("a wallet without an account gets its own number", async () => {
    expect(await readArtistId(accounts(0n), instance, artist)).toEqual({ artistId: newArtistId(artist), exists: false });
  });

  it("a wallet of an existing account has that account's ID, which can be another wallet's number", async () => {
    expect(await readArtistId(accounts(newArtistId(other)), instance, artist)).toEqual({ artistId: newArtistId(other), exists: true });
  });

  it("artistIdAddress turns an ID back into the address whose number it is", () => {
    expect(artistIdAddress(newArtistId(artist))).toBe(artist);
    expect(() => artistIdAddress(0n)).toThrow(FlowError);
    expect(() => artistIdAddress(1n << 160n)).toThrow(FlowError);
  });
});

describe("buildItem", () => {
  const draft = {
    artist,
    artistId: newArtistId(artist),
    collectionId: 2n,
    primary: { fileId: hash("11"), sha256: hash("22") },
    recordFileId: hash("33"),
    license: cc0License(hash("44")),
  };

  it("builds an original by one artist, with a media hash that commits to its files", () => {
    const { item, media } = buildItem(protocol, draft);
    expect(item.kind).toBe(ITEM_KIND.ORIGINAL);
    expect(item.contentHash).toBe(draft.primary.sha256);
    expect(media).toEqual([{ fileId: hash("11"), sha256Hash: hash("22"), role: FILE_ROLE.PRIMARY }]);
    expect(item.mediaHash).toBe(mediaHash(protocol, media));
    expect(item.payees).toEqual([{ artistId: newArtistId(artist), account: zeroAddress, share: 100_000 }]);
    expect(item.sale.saleKind).toBe(SALE_KIND.ENGLISH_AUCTION);
    expect(item.edition.saleKind).toBe(hash("00"));
  });

  it("builds an edition master with a cap", () => {
    const { item } = buildItem(protocol, { ...draft, edition: { maxCount: 5 } });
    expect(item.kind).toBe(ITEM_KIND.EDITION_MASTER);
    expect(item.edition).toEqual({ maxCount: 5, currency: zeroAddress, saleKind: SALE_KIND.UNIFORM_AUCTION, params: "0x" });
  });

  it("pays an artist ID that is not the wallet's own number when told so", () => {
    const { item } = buildItem(protocol, { ...draft, artistId: newArtistId(other) });
    expect(item.payees[0]?.artistId).toBe(newArtistId(other));
    expect(item.parties[0]?.account).toBe(artist);
  });

  it("refuses shares that do not add up, a payee who is not a party, and a party listed twice", () => {
    const half = { artistId: newArtistId(artist), account: zeroAddress, share: 50_000 };
    expect(() => buildItem(protocol, { ...draft, payees: [half] })).toThrow(/100,000/);
    expect(() => buildItem(protocol, { ...draft, payees: [half, { artistId: 0n, account: other, share: 50_000 }] })).toThrow(/more payees than parties/);
    const third = "0x3333333333333333333333333333333333333333";
    expect(() =>
      buildItem(protocol, { ...draft, collaborators: [other], payees: [half, { artistId: 0n, account: third, share: 50_000 }] })
    ).toThrow(/not a party/);
    expect(() => buildItem(protocol, { ...draft, payees: [{ artistId: 5n, account: other, share: 100_000 }] })).toThrow(/exactly one/);
    expect(() => buildItem(protocol, { ...draft, collaborators: [artist] })).toThrow(/once/);
    expect(() => buildItem(protocol, { ...draft, otherMedia: [{ fileId: hash("55"), sha256Hash: hash("66"), role: FILE_ROLE.PRIMARY }] })).toThrow(/one primary/);
  });

  it("puts payees in the order the contracts accept: by artist ID, then by address", () => {
    const lead = { artistId: newArtistId(artist), account: zeroAddress, share: 70_000 };
    const fixed = { artistId: 0n, account: other, share: 30_000 };
    const oneWay = buildItem(protocol, { ...draft, collaborators: [other], payees: [lead, fixed] }).item;
    const otherWay = buildItem(protocol, { ...draft, collaborators: [other], payees: [fixed, lead] }).item;
    expect(oneWay.payees).toEqual([fixed, lead]);
    expect(otherWay.payees).toEqual([fixed, lead]);
    expect(itemHash(protocol, oneWay)).toBe(itemHash(protocol, otherWay));
    expect(canonicalPayees([lead, fixed])).toEqual([fixed, lead]);
    expect(() => canonicalPayees([lead, lead])).toThrow(/twice/);
  });

  it("refuses a zero share, and the lead artist paid at a fixed address", () => {
    const lead = { artistId: newArtistId(artist), account: zeroAddress, share: 100_000 };
    expect(() =>
      buildItem(protocol, { ...draft, collaborators: [other], payees: [lead, { artistId: 0n, account: other, share: 0 }] })
    ).toThrow(/above zero/);
    expect(() => buildItem(protocol, { ...draft, payees: [{ artistId: 0n, account: artist, share: 100_000 }] })).toThrow(/through its account/);
  });

  it("gives another item hash for another collection, record or artist", () => {
    const base = itemHash(protocol, buildItem(protocol, draft).item);
    expect(itemHash(protocol, buildItem(protocol, { ...draft, collectionId: 3n }).item)).not.toBe(base);
    expect(itemHash(protocol, buildItem(protocol, { ...draft, recordFileId: hash("77") }).item)).not.toBe(base);
    expect(itemHash(protocol, buildItem(protocol, { ...draft, artist: other, artistId: newArtistId(other) }).item)).not.toBe(base);
  });
});

describe("an item that is minted already", () => {
  const token = instance.addresses.stream;
  const mine = buildItem(protocol, {
    artist,
    artistId: newArtistId(artist),
    collectionId: 2n,
    primary: { fileId: hash("11"), sha256: hash("22") },
    recordFileId: hash("33"),
    license: cc0License(hash("44")),
  }).item;
  const stream = (tokenOfContent: bigint, itemHashOf: Hex) =>
    mockChain({
      chainId: instance.chainId,
      contracts: { [token]: { abi: streamAbiForTests, functions: { tokenOfContent: () => tokenOfContent, itemHashOf: () => itemHashOf } } },
    });

  it("is not minted: null", async () => {
    expect(await readMintedToken(stream(0n, hash("00")), instance, token, mine)).toBeNull();
  });

  it("is the same item: its token is adopted", async () => {
    expect(await readMintedToken(stream(7n, itemHash(protocol, mine)), instance, token, mine)).toBe(7n);
  });

  it("was burned (itemHashOf reverts): not minted now, the contract decides whether it may be minted again", async () => {
    const burned = mockChain({
      chainId: instance.chainId,
      contracts: {
        [token]: {
          abi: streamAbiForTests,
          functions: {
            tokenOfContent: () => 7n,
            itemHashOf: () => {
              throw new MockRevert("ERC721NonexistentToken", [7n]);
            },
          },
        },
      },
    });
    expect(await readMintedToken(burned, instance, token, mine)).toBeNull();
  });

  it("answers no burn when itemHashOf fails with anything but the token's own nonexistent-token error", async () => {
    const failing = (failure: Error) =>
      mockChain({
        chainId: instance.chainId,
        contracts: {
          [token]: {
            abi: streamAbiForTests,
            functions: {
              tokenOfContent: () => 7n,
              itemHashOf: () => {
                throw failure;
              },
            },
          },
        },
      });
    // A revert the node gives no data for, and one with another name: neither says the token was burned.
    await expect(readMintedToken(failing(new MockBareRevert()), instance, token, mine)).rejects.toMatchObject({ name: "ContractFunctionExecutionError" });
    await expect(readMintedToken(failing(new MockRevert("InvalidMint")), instance, token, mine)).rejects.toMatchObject({ name: "ContractFunctionExecutionError" });
  });

  it("is the same image minted from ANOTHER item: refused, never adopted", async () => {
    const theirs = itemHash(protocol, { ...mine, collectionId: 9n });
    await expect(readMintedToken(stream(7n, theirs), instance, token, mine)).rejects.toMatchObject({ code: "CONTENT_ALREADY_MINTED" });
  });
});

describe("decodeStartCalldata", () => {
  const start = vectors.curated.starts[0];
  const stream = vectors.curated.stream as Address;
  const item = decodeAbiParameters([PACKAGE_ITEM_ABI], start.item)[0];

  it("reads the item, root and proof out of EnglishAuction.start and startWithBid", () => {
    for (const data of [
      encodeFunctionData({ abi: englishAuctionAbi, functionName: "start", args: [stream, start.request] }),
      encodeFunctionData({ abi: englishAuctionAbi, functionName: "startWithBid", args: [stream, start.request, zeroAddress] }),
    ]) {
      const decoded = decodeStartCalldata(data);
      expect(decoded?.token).toBe(stream);
      expect(itemHash(protocol, decoded?.item ?? item)).toBe(itemHash(protocol, item));
      expect(decoded?.packageRoot).toBe(vectors.curated.root);
      expect(decoded?.proof).toEqual(start.proof);
      expect(decoded?.media).toBeNull();
    }
  });

  it("reads the media too out of SaleStarter.start", () => {
    const media = [{ fileId: hash("11"), sha256Hash: hash("22"), role: 0 }];
    const data = encodeFunctionData({ abi: saleStarterAbi, functionName: "start", args: [zeroAddress, stream, start.request, media] });
    expect(decodeStartCalldata(data)?.media).toEqual(media);
  });

  it("reads an Independent Stream request, which has no package root", () => {
    const v = vectors.independent;
    const data = encodeFunctionData({ abi: englishAuctionAbi, functionName: "start", args: [v.token, v.start.request] });
    const decoded = decodeStartCalldata(data);
    expect(decoded?.packageRoot).toBeNull();
    expect(itemHash(protocol, decoded?.item ?? item)).toBe(v.start.itemHash);
    expect(decoded?.media).toHaveLength(1);
  });

  it("answers null for any other call", () => {
    expect(decodeStartCalldata("0x")).toBeNull();
    expect(decodeStartCalldata(encodeFunctionData({ abi: englishAuctionAbi, functionName: "settle", args: [1n] }))).toBeNull();
    expect(decodeStartCalldata(encodeFunctionData({ abi: englishAuctionAbi, functionName: "start", args: [stream, "0x1234"] }))).toBeNull();
  });
});

describe("itemProblems names the broken rule", () => {
  const base = buildItem(protocol, {
    artist,
    artistId: newArtistId(artist),
    collectionId: 2n,
    primary: { fileId: hash("11"), sha256: hash("22") },
    recordFileId: hash("33"),
    license: cc0License(hash("44")),
    collaborators: [other],
    payees: [
      { artistId: 0n, account: other, share: 30_000 },
      { artistId: newArtistId(artist), account: zeroAddress, share: 70_000 },
    ],
  }).item;
  const [fixedPayee, leadPayee] = base.payees;
  const [leadParty, otherParty] = base.parties;
  if (!fixedPayee || !leadPayee || !leadParty || !otherParty) throw new Error("the item has two payees and two parties");
  const rules = (item: typeof base, independent = false) => itemProblems(item, { independent }).map((problem) => problem.rule);

  it("finds nothing wrong with a good item", () => {
    expect(itemProblems(base)).toEqual([]);
  });

  it("names each rule", () => {
    expect(rules({ ...base, payees: [...base.payees].reverse() })).toEqual(["PAYEE_ORDER"]);
    expect(rules({ ...base, payees: [{ ...fixedPayee, share: 0 }, { ...leadPayee, share: 100_000 }] })).toEqual(["PAYEE_SHARE_ZERO"]);
    expect(rules({ ...base, payees: [{ ...fixedPayee, share: 20_000 }, leadPayee] })).toEqual(["SHARES_TOTAL"]);
    expect(rules({ ...base, parties: [leadParty] })).toEqual(["PAYEE_COUNT", "PAYEE_NOT_A_PARTY"]);
    expect(rules({ ...base, parties: [leadParty, leadParty] })).toContain("PARTY_TWICE");
    expect(rules({ ...base, parties: [{ account: artist, role: 1 }, otherParty] })).toEqual(["LEAD_ARTIST_ROLE"]);
    expect(rules({ ...base, license: { ...base.license, spdxId: "CC0 1.0" } })).toEqual(["LICENSE_ID"]);
    expect(rules({ ...base, seedPolicy: 1 })).toEqual(["SEED"]);
    expect(rules({ ...base, sale: { ...base.sale, currency: other } })).toEqual(["SALE_TERMS"]);
    expect(rules({ ...base, payees: [{ artistId: 0n, account: artist, share: 100_000 }] })).toEqual(["PAYEE_IS_LEAD_ADDRESS"]);
  });

  it("lets an Independent item pay an address that is not a party", () => {
    const outsider = { ...base, parties: [leadParty] };
    expect(rules(outsider, true)).toEqual([]);
  });

  // An item for an artist's own contract with one party, the artist, who is paid by artist ID.
  const own = { ...base, parties: [leadParty] };

  it("holds an Independent item to ETH named as the zero address", () => {
    // IndependentStreamRegistry._checkItem takes CURRENCY_ETH alone; PackageRegistry._checkItem takes both values.
    expect(rules({ ...own, sale: { ...own.sale, currency: CURRENCY_DEFAULT } }, true)).toEqual(["SALE_TERMS"]);
    expect(rules({ ...base, sale: { ...base.sale, currency: CURRENCY_DEFAULT } })).toEqual([]);
  });

  it("lets an Independent item have 64 payees, and no more", () => {
    const fixed = (count: number) =>
      Array.from({ length: count }, (_, index) => ({ artistId: 0n, account: getAddress(toHex(index + 1, { size: 20 })), share: index === 0 ? 100_000 - (count - 1) : 1 }));
    expect(rules({ ...own, payees: fixed(64) }, true)).toEqual([]);
    expect(rules({ ...own, payees: fixed(65) }, true)).toEqual(["PAYEE_COUNT"]);
    expect(rules({ ...own, payees: [] }, true)).toEqual(["PAYEE_COUNT", "SHARES_TOTAL"]);
  });

  it("holds a payee an Independent item names by artist ID to the parties' addresses", () => {
    // The registry compares the ID with each party's address as a number, and reads no account for it.
    const stranger = { artistId: newArtistId(other), account: zeroAddress, share: 100_000 };
    expect(rules({ ...own, payees: [stranger] }, true)).toEqual(["PAYEE_NOT_A_PARTY"]);
    expect(rules({ ...own, parties: [leadParty, otherParty], payees: [stranger] }, true)).toEqual([]);
    // The package registry reads each party's account from the chain, so the curated check says nothing here.
    expect(rules({ ...base, payees: [{ artistId: 99n, account: zeroAddress, share: 100_000 }] })).toEqual([]);
  });

  it("holds the first party of an Independent item to the contract's artist ID, when that is given", () => {
    expect(itemProblems(own, { independent: true, artistId: newArtistId(artist) })).toEqual([]);
    const wrong = itemProblems(own, { independent: true, artistId: newArtistId(other) });
    expect(wrong.map((problem) => problem.rule)).toEqual(["LEAD_NOT_CONTRACT_ARTIST"]);
    expect(wrong[0]?.message).toContain(artist);
    // Without the ID nothing can be said about the first party, and the curated contract has no such rule.
    expect(itemProblems(own, { independent: true })).toEqual([]);
    expect(itemProblems(base, { artistId: newArtistId(other) })).toEqual([]);
  });

  it("names a zero content hash and an unknown kind for both contracts", () => {
    expect(rules({ ...base, contentHash: ZERO_HASH })).toEqual(["CONTENT_HASH"]);
    expect(rules({ ...own, contentHash: ZERO_HASH }, true)).toEqual(["CONTENT_HASH"]);
    // The package registry also holds a kind it does not know to the edition terms of a master.
    expect(rules({ ...base, kind: 2 })).toEqual(["KIND", "EDITION_TERMS"]);
    expect(rules({ ...own, kind: 2 }, true)).toEqual(["KIND"]);
  });

  it("names the edition terms the package registry refuses", () => {
    const { edition } = base;
    for (const filled of [{ maxCount: 5 }, { currency: other }, { saleKind: SALE_KIND.UNIFORM_AUCTION }, { params: "0x00" as Hex }]) {
      expect(rules({ ...base, edition: { ...edition, ...filled } })).toEqual(["EDITION_TERMS"]);
      // The Independent Stream registry has no rule on edition terms.
      expect(rules({ ...own, edition: { ...edition, ...filled } }, true)).toEqual([]);
    }
    const master = { ...base, kind: ITEM_KIND.EDITION_MASTER, edition: { ...edition, saleKind: SALE_KIND.UNIFORM_AUCTION, maxCount: 10 } };
    expect(rules(master)).toEqual([]);
    expect(rules({ ...master, edition: { ...master.edition, saleKind: ZERO_HASH } })).toEqual(["EDITION_TERMS"]);
    expect(rules({ ...master, edition: { ...master.edition, params: `0x${"00".repeat(64)}` } })).toEqual([]);
    expect(rules({ ...master, edition: { ...master.edition, params: `0x${"00".repeat(65)}` } })).toEqual(["EDITION_TERMS"]);
  });

  it("finds nothing wrong with the items the Solidity tests minted", () => {
    const independent = decodeStartCalldata(encodeFunctionData({ abi: englishAuctionAbi, functionName: "start", args: [vectors.independent.token as Address, vectors.independent.start.request as Hex] }));
    if (!independent) throw new Error("the vectors hold the start request of an Independent item");
    expect(itemProblems(independent.item, { independent: true, artistId: newArtistId(artist) })).toEqual([]);
    for (const start of vectors.curated.starts as { request: Hex }[]) {
      const curated = decodeStartCalldata(encodeFunctionData({ abi: englishAuctionAbi, functionName: "start", args: [vectors.curated.stream as Address, start.request] }));
      expect(curated && itemProblems(curated.item)).toEqual([]);
    }
  });
});

describe("the Independent item actions check the item before anything is signed or sent", () => {
  const token = vectors.independent.token as Address;
  const started = decodeStartCalldata(encodeFunctionData({ abi: englishAuctionAbi, functionName: "start", args: [token, vectors.independent.start.request as Hex] }));
  if (!started) throw new Error("the vectors hold the start request of an Independent item");
  const { item } = started;
  /**
   * A registry that lists `token` for `artistId` and has approved every item at 5%, from the
   * wallet `artist`. `approverActs` says whether that wallet is still a wallet of the account,
   * and `used` whether every item is minted already.
   */
  const clients = (artistId: bigint, status = 1, approverActs = true, used = false) => {
    const asked: string[] = [];
    const sent: string[] = [];
    const use: StreamClients = {
      public: mockChain({
        chainId: instance.chainId,
        contracts: {
          [instance.addresses.independentRegistry]: {
            abi: independentStreamRegistryAbi,
            functions: {
              listingOf: () => ({ artistId, status, form: 0, feeShare: 10_000, deployer: zeroAddress, partner: zeroAddress }),
              itemOf: () => ({ approved: true, used, royaltyRate: 5_000, approver: artist }),
              approveItem: () => undefined,
            },
          },
          [instance.addresses.accounts]: {
            abi: accountsAbiForTests,
            functions: { isWallet: (id: bigint, wallet: Address) => approverActs && id === artistId && wallet === artist },
          },
        },
      }),
      wallet: chainOnlyWallet(instance.chainId, asked),
      sendTransaction: (request) => {
        sent.push(request.functionName);
        return Promise.reject(new Error("the sender was asked"));
      },
    };
    return { use, asked, sent };
  };
  const refused = { code: "INVALID_INPUT", message: expect.stringMatching(/LEAD_NOT_CONTRACT_ARTIST/) };

  it("approveIndependentItem refuses an item whose first party is not the contract's artist", async () => {
    // A contract listed for another artist ID: the registry would refuse the start, with no reason, after every signature.
    const { use, asked, sent } = clients(newArtistId(other));
    await expect(approveIndependentItem(use, instance, { token, item, royaltyRate: 4_000 })).rejects.toMatchObject(refused);
    expect([asked, sent]).toEqual([[], []]);
  });

  it("signIndependentConsent refuses the same item", async () => {
    const { use, asked } = clients(newArtistId(other));
    await expect(signIndependentConsent(use, instance, { token, item, royaltyRate: 5_000 })).rejects.toMatchObject(refused);
    expect(asked).toEqual([]);
  });

  it("both refuse an item the Independent Stream registry refuses for its terms", async () => {
    const { use, asked, sent } = clients(newArtistId(artist));
    const inDefaultCurrency = { ...item, sale: { ...item.sale, currency: CURRENCY_DEFAULT } };
    const rule = { code: "INVALID_INPUT", message: expect.stringMatching(/SALE_TERMS/) };
    await expect(approveIndependentItem(use, instance, { token, item: inDefaultCurrency, royaltyRate: 5_000 })).rejects.toMatchObject(rule);
    await expect(signIndependentConsent(use, instance, { token, item: inDefaultCurrency, royaltyRate: 5_000 })).rejects.toMatchObject(rule);
    expect([asked, sent]).toEqual([[], []]);
  });

  it("an item of the contract's artist passes the check, and the action goes on", async () => {
    const { use, sent } = clients(newArtistId(artist));
    // Approved already at this rate: nothing is sent.
    expect(await approveIndependentItem(use, instance, { token, item, royaltyRate: 5_000 })).toBeNull();
    // At another rate the approval is sent: this sender refuses, which shows the check let it through.
    await expect(approveIndependentItem(use, instance, { token, item, royaltyRate: 4_000 })).rejects.toThrow();
    expect(sent).toEqual(["approveItem"]);
  });

  it("a contract the registry has not listed is left to the registry: the first party is not judged", async () => {
    const { use, sent } = clients(0n, 0);
    await expect(approveIndependentItem(use, instance, { token, item, royaltyRate: 4_000 })).rejects.toThrow();
    expect(sent).toEqual(["approveItem"]);
  });

  it("readIndependentApproval names the approver and says whether the approval is in force", async () => {
    const itemHashOf = itemHash(protocol, item);
    const acting = clients(newArtistId(artist));
    expect(await readIndependentApproval(acting.use.public, instance, { token, itemHash: itemHashOf })).toEqual({ approved: true, used: false, royaltyRate: 5_000, approver: artist, inForce: true });
    // The approver has left the artist's account: the registry still stores the approval and no longer uses it.
    const left = clients(newArtistId(artist), 1, false);
    expect(await readIndependentApproval(left.use.public, instance, { token, itemHash: itemHashOf })).toEqual({ approved: true, used: false, royaltyRate: 5_000, approver: artist, inForce: false });
  });

  it("the approval of a minted item is used up: it is not made again, and no consent is signed for it", async () => {
    // The approver is still a wallet of the account, and the item is minted: only `used` refuses.
    const { use, asked, sent } = clients(newArtistId(artist), 1, true, true);
    expect(await readIndependentApproval(use.public, instance, { token, itemHash: itemHash(protocol, item) })).toEqual({ approved: true, used: true, royaltyRate: 5_000, approver: artist, inForce: false });
    const minted = { code: "ITEM_NOT_APPROVED" };
    await expect(approveIndependentItem(use, instance, { token, item, royaltyRate: 5_000 })).rejects.toMatchObject(minted);
    await expect(approveIndependentItem(use, instance, { token, item, royaltyRate: 4_000 })).rejects.toMatchObject(minted);
    await expect(signIndependentConsent(use, instance, { token, item, royaltyRate: 5_000 })).rejects.toMatchObject(minted);
    expect([asked, sent]).toEqual([[], []]);
  });

  it("an approval whose approver has left the account is made again, and no consent is signed for it", async () => {
    const { use, asked, sent } = clients(newArtistId(artist), 1, false);
    // The same rate as the stored approval: it is sent all the same, because the stored one is not used.
    await expect(approveIndependentItem(use, instance, { token, item, royaltyRate: 5_000 })).rejects.toThrow();
    expect(sent).toEqual(["approveItem"]);
    await expect(signIndependentConsent(use, instance, { token, item, royaltyRate: 5_000 })).rejects.toMatchObject({ code: "ITEM_NOT_APPROVED" });
    expect(asked).toEqual([]);
  });
});

describe("display advice, records and vault payees", () => {
  it("treats SVG, HTML and scripts as active content", () => {
    expect(displayAdvice("image/png")).toMatchObject({ kind: "image", active: false });
    expect(displayAdvice("image/svg+xml")).toMatchObject({ kind: "svg", active: true, iframeSandbox: null });
    expect(displayAdvice("text/html")).toMatchObject({ kind: "document", active: true, iframeSandbox: "allow-scripts" });
    expect(displayAdvice("text/javascript")).toMatchObject({ kind: "document", active: true });
    expect(displayAdvice("application/json")).toMatchObject({ kind: "text", active: false });
    expect(displayAdvice("video/mp4").kind).toBe("media");
    expect(displayAdvice("application/pdf").kind).toBe("download");
    expect(displayAdvice("").kind).toBe("download");
  });

  it("parseRecord reads the known keys and throws at nothing", () => {
    const parsed = parseRecord({ name: "Meridian", description: 5, artists: ["A", 7], year: 2026, attributes: [{ trait_type: "Mood", value: "calm" }, { value: 1 }], extra: true });
    expect(parsed).toMatchObject({ name: "Meridian", description: null, artists: ["A"], year: 2026, medium: null, other: { extra: true } });
    expect(parsed.attributes).toEqual([{ trait_type: "Mood", value: "calm" }]);
    for (const junk of [null, "text", 7, [], undefined]) expect(parseRecord(junk)).toMatchObject({ name: null, artists: [], attributes: [] });
  });

  it("royaltyPayees puts the two fixed payees in address order", () => {
    const [low, high] = BigInt(artist) < BigInt(other) ? [artist, other] : [other, artist];
    expect(royaltyPayees(low, high, 25_000)).toEqual([
      { artistId: 0n, account: low, share: 75_000 },
      { artistId: 0n, account: high, share: 25_000 },
    ]);
    expect(royaltyPayees(high, low, 25_000)).toEqual([
      { artistId: 0n, account: low, share: 25_000 },
      { artistId: 0n, account: high, share: 75_000 },
    ]);
  });

  it("prepareFile refuses a MIME type the content store would refuse after the chunks were paid for", () => {
    const bytes = new Uint8Array([1, 2, 3]);
    expect(prepareFile(bytes, "image/svg+xml").mimeType).toBe("image/svg+xml");
    for (const bad of ["Image/PNG", "image", "image/", "image/png; charset=utf-8", "a/b/c", `x/${"y".repeat(70)}`]) {
      expect(() => prepareFile(bytes, bad), bad).toThrow(/MIME/);
    }
  });
});

describe("who can take a payee's share out", () => {
  const payout = "0x00000000000000000000000000000000000000A1" as const;
  const other = "0x00000000000000000000000000000000000000B2" as const;

  it("an artist payee: only the wallet that is the payout address", () => {
    const payee = { releasableBy: "payoutAddress", paidTo: payout } as const;
    expect(canRelease(payee, payout)).toBe(true);
    expect(canRelease(payee, payout.toLowerCase() as Address)).toBe(true);
    expect(canRelease(payee, other)).toBe(false);
    expect(canRelease(payee, null)).toBe(false);
    // An account that does not exist yet has no payout address, so nobody can.
    expect(canRelease({ releasableBy: "payoutAddress", paidTo: null }, other)).toBe(false);
  });

  it("a payee at a fixed address: any connected wallet, none when not connected", () => {
    const payee = { releasableBy: "anyone", paidTo: payout } as const;
    expect(canRelease(payee, other)).toBe(true);
    expect(canRelease(payee, undefined)).toBe(false);
  });
});
