// SPDX-License-Identifier: Apache-2.0
import { bytesToHex, getAddress, zeroAddress, type Address, type Hex, type PublicClient } from "viem";

import { accountsAbi } from "../../src/generated/abis/Accounts.js";
import { contentStoreAbi } from "../../src/generated/abis/ContentStore.js";
import { englishAuctionAbi } from "../../src/generated/abis/EnglishAuction.js";
import { independentStreamRegistryAbi } from "../../src/generated/abis/IndependentStreamRegistry.js";
import { splitLedgerAbi } from "../../src/generated/abis/SplitLedger.js";
import { stream6529Abi } from "../../src/generated/abis/Stream6529.js";
import { streamDirectory6529Abi } from "../../src/generated/abis/StreamDirectory6529.js";
import { streamWorkFacts6529Abi } from "../../src/generated/abis/StreamWorkFacts6529.js";
import { workDeliveryAbi } from "../../src/generated/abis/WorkDelivery.js";
import { buildItem, cc0License, itemHash, newArtistId, prepareFile, vaultAddress, ZERO_HASH, type EventLogs, type LogSource, type PreparedFile } from "./exports.js";
import { instance } from "./instance.js";
import { MockBareRevert, MockRevert, mockChain, type MockCall } from "./mockChain.js";
import { testAccount } from "./wallet.js";

const hash = (byte: string): Hex => `0x${byte.repeat(32)}`;
const text = (value: string): Uint8Array => new TextEncoder().encode(value);

type Answers = Record<string, (...args: any[]) => unknown>;

/** A prepared file as `ContentStore.fileInfo` answers it. */
export function fileInfoOf(file: PreparedFile) {
  return { sha256Hash: file.sha256, length: file.length, chunkCount: BigInt(file.chunks.length), encoding: file.encoding, mimeType: file.mimeType, digestKind: 0 };
}

/** A made-up work on a mock chain, and what the chain was asked while a test read it. */
export interface MockWork {
  readonly client: PublicClient;
  readonly token: Address;
  readonly tokenId: bigint;
  /** The art (an SVG stored as it is) and the descriptive record (JSON). */
  readonly art: PreparedFile;
  readonly record: PreparedFile;
  readonly item: ReturnType<typeof buildItem>["item"];
  readonly itemHash: Hex;
  /** The work as `workOf` answers it. */
  readonly work: Record<string, unknown>;
  /** Every `eth_call` the chain got, in order. */
  readonly calls: MockCall[];
  /** Answers every event query from the lists of the fixture: pass it as `logSource`. */
  readonly logSource: LogSource;
  /** The block the chain reports as its latest. */
  readonly head: bigint;
}

/**
 * One curated original, minted and with its record open, on a mock chain: every contract the
 * work page reads answers for it, and a test replaces single answers to state what an RPC
 * would say, a lie included.
 *
 * `token` puts the work on an artist's own contract at that address. The Independent Stream
 * registry then lists the contract as active for the artist, and the directory names that
 * registry as its Independent Stream module.
 *
 * `answers` replaces functions by contract (`token`, `facts`, `store`, `delivery`, `accounts`,
 * `auction`, `ledger`, `registry`, `directory`). `logs` replaces the logs of an event by its
 * name; a function there is called on each query and may throw. `refuse` makes the chain fail a
 * call, as a node would. `rpc` answers further RPC methods, by name.
 */
export function mockWork(
  options: {
    readonly token?: Address;
    readonly answers?: Partial<Record<"token" | "facts" | "store" | "delivery" | "accounts" | "auction" | "ledger" | "registry" | "directory", Answers>>;
    readonly logs?: Record<string, readonly unknown[] | (() => readonly unknown[])>;
    readonly refuse?: (call: MockCall) => Error | undefined;
    readonly rpc?: Record<string, (params: any) => unknown>;
  } = {}
): MockWork {
  const a = instance.addresses;
  const token = options.token ?? a.stream;
  const tokenId = 1n;
  const head = 100n;
  const artist = testAccount.address;
  const artistId = newArtistId(artist);
  const art = prepareFile(text('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"><rect width="1" height="1"/></svg>'), "image/svg+xml");
  const record = prepareFile(text(JSON.stringify({ name: "A test work", description: "Made for the unit tests." })), "application/json");
  const files = new Map<string, PreparedFile>([
    [art.fileId, art],
    [record.fileId, record],
  ]);
  const stored = (fileId: Hex): PreparedFile => {
    const file = files.get(fileId);
    // The store's own error for a file nobody registered.
    if (!file) throw new MockRevert("ContentFileUnknown", [fileId]);
    return file;
  };
  const licenseText = hash("44");
  const { item, media } = buildItem(instance.protocol, {
    artist,
    artistId,
    collectionId: 1n,
    primary: { fileId: art.fileId, sha256: art.sha256 },
    recordFileId: record.fileId,
    license: cc0License(licenseText),
  });
  const hashOfItem = itemHash(instance.protocol, item);
  const seller = vaultAddress(instance, item.payees);
  // A royalty receiver nobody has created a vault for: the ledger has no WalletCreated event for it.
  const royaltyReceiver = getAddress(`0x${"c7".repeat(20)}`);
  const work = {
    itemHash: hashOfItem,
    artistId,
    collectionId: 1,
    serial: 1,
    kind: 0,
    seedPolicy: 0,
    outcome: 0,
    royaltyReceiver,
    royaltyRate: 5_000,
    royaltyRateLocked: false,
    seed: ZERO_HASH,
  };
  const facts = {
    recordFileId: record.fileId,
    licenseTextFileId: licenseText,
    renderer: zeroAddress,
    opened: true,
    finalized: false,
    onChainComplete: true,
    licenseLocked: false,
    repinLocked: false,
    rendererCodeHash: ZERO_HASH,
    licenseId: item.license.spdxId,
    media: [{ fileId: art.fileId, role: 0 }],
  };
  // The auction's own error for a token whose sale it does not know.
  const unknownSale = (id: bigint) => {
    throw new MockRevert("UnknownSale", [id]);
  };
  const noAnswer = () => {
    throw new MockBareRevert();
  };
  const logs: Record<string, readonly unknown[] | (() => readonly unknown[])> = {
    WorkMinted: [
      {
        blockNumber: 5n,
        logIndex: 0,
        transactionHash: hash("d1"),
        args: {
          tokenId,
          collectionId: 1n,
          artistId,
          minter: a.englishAuction,
          serial: 1,
          facts: {
            itemHash: hashOfItem,
            contentHash: item.contentHash,
            artistId,
            collectionId: 1,
            kind: 0,
            seedPolicy: 0,
            seed: ZERO_HASH,
            royaltyReceiver,
            royaltyRate: 5_000,
            packageRoot: ZERO_HASH,
            mediaHash: item.mediaHash,
            recordFileId: record.fileId,
            seller,
          },
        },
      },
    ],
    RecordOpened: [{ blockNumber: 6n, logIndex: 0, transactionHash: hash("d2"), args: { token, tokenId, item, media } }],
    SaleStarted: [],
    BidPlaced: [],
    SaleSettled: [],
    WalletCreated: [],
    ...options.logs,
  };
  const logSource: LogSource = (query) => {
    const answer = logs[query.event.name];
    if (answer === undefined) return Promise.reject(new Error(`mock work: no logs for ${query.event.name}`));
    try {
      return Promise.resolve((typeof answer === "function" ? answer() : answer) as unknown as EventLogs<typeof query.event>);
    } catch (error) {
      return Promise.reject(error instanceof Error ? error : new Error(String(error)));
    }
  };
  const calls: MockCall[] = [];
  const client = mockChain({
    chainId: instance.chainId,
    calls,
    ...(options.refuse ? { refuse: options.refuse } : {}),
    rpc: { eth_blockNumber: () => `0x${head.toString(16)}`, ...options.rpc },
    contracts: {
      [token]: {
        abi: stream6529Abi,
        functions: {
          workOf: () => work,
          ownerOf: () => artist,
          collectionOf: () => ({ exists: true, minted: 1, metadataHash: ZERO_HASH, name: "Test works" }),
          tokenOfContent: () => tokenId,
          // No renderer answers: the page then has no marketplace metadata.
          tokenURI: noAnswer,
          ...options.answers?.token,
        },
      },
      [a.workFacts]: { abi: streamWorkFacts6529Abi, functions: { factsOf: () => facts, ...options.answers?.facts } },
      [a.accounts]: {
        abi: accountsAbi,
        functions: {
          artist: () => [{ root: artist, payout: artist, profileId: hash("51"), profileDocHash: hash("52") }, 0],
          payoutAddress: () => artist,
          ...options.answers?.accounts,
        },
      },
      [a.contentStore]: {
        abi: contentStoreAbi,
        functions: {
          fileInfo: (fileId: Hex) => fileInfoOf(stored(fileId)),
          isComplete: (fileId: Hex) => stored(fileId) !== undefined,
          chunkHash: (fileId: Hex, index: bigint) => stored(fileId).chunkHashes[Number(index)],
          readChunk: (fileId: Hex, index: bigint) => bytesToHex(stored(fileId).chunks[Number(index)] ?? new Uint8Array()),
          ...options.answers?.store,
        },
      },
      [a.workDelivery]: { abi: workDeliveryAbi, functions: { locators: () => [], ...options.answers?.delivery } },
      [a.englishAuction]: {
        abi: englishAuctionAbi,
        functions: {
          // The sale's own reads revert with UnknownSale for a token whose sale the auction does
          // not know. `pendingDelivery` answers the zero address for it.
          auction: unknownSale,
          auctionClock: unknownSale,
          minimumBid: unknownSale,
          pendingDelivery: () => zeroAddress,
          refusableAt: unknownSale,
          config: () => ({ duration: 86_400, extensionWindow: 600, incrementShare: 5_000, refusalGas: 100_000 }),
          paused: () => false,
          RESTART_DELAY: () => 3_600n,
          ...options.answers?.auction,
        },
      },
      [a.splitLedger]: {
        abi: splitLedgerAbi,
        functions: {
          walletFor: (payees: typeof item.payees) => vaultAddress(instance, payees),
          releasable: () => 0n,
          released: () => 0n,
          markOf: () => [0n, 0n],
          isWallet: () => false,
          ...options.answers?.ledger,
        },
      },
      [a.independentRegistry]: {
        abi: independentStreamRegistryAbi,
        functions: {
          // An active listing of an ERC-721 contract with no editions contract, as `entry` answers it.
          entry: () => ({ form: 0, partner: zeroAddress, artistId, templateVersion: 1, codeHash: hash("c0"), feeShare: 10_000, status: 1 }),
          isActive: () => true,
          ...options.answers?.registry,
        },
      },
      [a.streamDirectory]: { abi: streamDirectory6529Abi, functions: { moduleOf: () => a.independentRegistry, ...options.answers?.directory } },
    },
  });
  return { client, token, tokenId, art, record, item, itemHash: hashOfItem, work, calls, logSource, head };
}
