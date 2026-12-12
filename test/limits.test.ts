// SPDX-License-Identifier: Apache-2.0
import { type Address, type Hex, concat, keccak256, toHex, zeroAddress } from "viem";
import { describe, expect, it } from "vitest";

import * as sdk from "./helpers/exports.js";
import {
  CHUNK_SIZE,
  FILE_ROLE,
  MAX_CHUNKS,
  MAX_PROOF_DEPTH,
  buildItem,
  cc0License,
  contentStoreAbiForTests,
  isPackageItem,
  itemHash,
  itemLeaf,
  manifestId,
  mediaHash,
  newArtistId,
  openRecord,
  prepareFile,
  previewCuratedItem,
  signMove,
  startCuratedSale,
  startIndependentSale,
  storeFile,
  type Manifest,
  type MediaFile,
  type PreparedFile,
  type StreamClients,
} from "./helpers/exports.js";
import { instance, vectors } from "./helpers/instance.js";
import { MockRevert, mockChain } from "./helpers/mockChain.js";
import { chainOnlyWallet } from "./helpers/wallet.js";
import { packageRegistryAbi } from "../src/generated/abis/PackageRegistry.js";
import { streamWorkFacts6529Abi } from "../src/generated/abis/StreamWorkFacts6529.js";

const protocol = instance.protocol;
const artist = vectors.independent.artist as Address;
const hash = (byte: string): Hex => `0x${byte.repeat(32)}`;
const draft = {
  artist,
  artistId: newArtistId(artist),
  collectionId: 2n,
  primary: { fileId: hash("11"), sha256: hash("22") },
  recordFileId: hash("33"),
  license: cc0License(hash("44")),
};
/** `count` further files after the primary one, each with its own file ID. */
const auxiliary = (count: number): MediaFile[] =>
  Array.from({ length: count }, (_, index) => ({ fileId: toHex(index + 1, { size: 32 }), sha256Hash: toHex(index + 1_000, { size: 32 }), role: FILE_ROLE.AUXILIARY }));

describe("the contracts' size limits", () => {
  // Typed here by hand from src/interfaces/types/Limits.sol, src/content/ContentStore.sol and
  // src/economics/Splits.sol of the contracts repository, which hold the same values at the
  // source commit of each instance.
  it("are exported with the values of Limits.sol, ContentStore.sol and Splits.sol", () => {
    const exported = sdk as unknown as Record<string, unknown>;
    const expected = {
      MAX_PARTIES: 16,
      MAX_MEDIA_FILES: 32,
      MAX_LICENSE_ID_BYTES: 64,
      MAX_LOCATORS_PER_FILE: 16,
      MAX_URI_BYTES: 2_048,
      MAX_RECORD_BYTES: 12_288,
      MAX_ARTISTS: 16,
      MAX_PREVIEW_BYTES: 16_384,
      MAX_PROOF_DEPTH: 32,
      CHUNK_SIZE: 24_575,
      MAX_CHUNKS: 4_096,
      MAX_MIME_LENGTH: 64,
      MAX_PAYEES: 64,
    };
    expect(Object.fromEntries(Object.keys(expected).map((name) => [name, exported[name]]))).toEqual(expected);
  });
});

describe("a work's media list", () => {
  it("buildItem takes 32 files and refuses 33, which no record could ever list", () => {
    expect(buildItem(protocol, { ...draft, otherMedia: auxiliary(31) }).media).toHaveLength(32);
    expect(() => buildItem(protocol, { ...draft, otherMedia: auxiliary(32) })).toThrow(/1 to 32 media files.*33/);
  });

  // An item made elsewhere can commit to a list of 33 files: its hash is as good as any other.
  const media = [{ fileId: draft.primary.fileId, sha256Hash: draft.primary.sha256, role: FILE_ROLE.PRIMARY }, ...auxiliary(32)];
  const item = { ...buildItem(protocol, draft).item, mediaHash: mediaHash(protocol, media) };
  const unopened = { recordFileId: hash("00"), licenseTextFileId: hash("00"), renderer: artist, opened: false, finalized: false, onChainComplete: false, licenseLocked: false, repinLocked: false, rendererCodeHash: hash("00"), licenseId: "", media: [] };
  const clients = (asked: string[]): StreamClients => ({
    // Only the record's state is answered: a start that got as far as the token contract would fail on the mock.
    public: mockChain({ chainId: instance.chainId, contracts: { [instance.addresses.workFacts]: { abi: streamWorkFacts6529Abi, functions: { factsOf: () => unopened } } } }),
    wallet: chainOnlyWallet(instance.chainId, asked),
  });

  it("the starts and openRecord refuse a list of 33 files before anything is signed or sent", async () => {
    const asked: string[] = [];
    const refused = { code: "INVALID_INPUT", message: expect.stringMatching(/1 to 32 media files.*33/) };
    await expect(startCuratedSale(clients(asked), instance, { packageRoot: hash("aa"), item, proof: [], media })).rejects.toMatchObject(refused);
    await expect(startCuratedSale(clients(asked), instance, { packageRoot: hash("aa"), item, proof: [], media, firstBid: 1n })).rejects.toMatchObject(refused);
    await expect(startIndependentSale(clients(asked), instance, { token: vectors.independent.token as Address, item, media })).rejects.toMatchObject(refused);
    await expect(openRecord(clients(asked), instance, { tokenId: 1n, item, media })).rejects.toMatchObject(refused);
    expect(asked).toEqual([]);
  });

  it("a media hash written in upper case is the same hash", async () => {
    const built = buildItem(protocol, draft);
    const upper = { ...built.item, mediaHash: `0x${built.item.mediaHash.slice(2).toUpperCase()}` as const };
    // The list passes, and the action goes on to contracts this mock does not answer.
    const error: unknown = await openRecord(clients([]), instance, { tokenId: 1n, item: upper, media: built.media }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toMatchObject({ code: "INVALID_INPUT" });
  });

  it("the starts and openRecord refuse a list whose first file is not the item's content", async () => {
    const swapped = [{ ...media[0], sha256Hash: hash("99") }, ...auxiliary(1)] as MediaFile[];
    const other = { ...item, mediaHash: mediaHash(protocol, swapped) };
    const refused = { code: "INVALID_INPUT", message: expect.stringMatching(/first file/) };
    await expect(startCuratedSale(clients([]), instance, { packageRoot: hash("aa"), item: other, proof: [], media: swapped })).rejects.toMatchObject(refused);
    await expect(openRecord(clients([]), instance, { tokenId: 1n, item: other, media: swapped })).rejects.toMatchObject(refused);
    const twoPrimaries = [media[0], { ...auxiliary(1)[0], role: FILE_ROLE.PRIMARY }] as MediaFile[];
    await expect(
      startCuratedSale(clients([]), instance, { packageRoot: hash("aa"), item: { ...item, mediaHash: mediaHash(protocol, twoPrimaries) }, proof: [], media: twoPrimaries })
    ).rejects.toMatchObject({ code: "INVALID_INPUT", message: expect.stringMatching(/primary/) });
  });
});

describe("a file the content store cannot register", () => {
  const full = new Uint8Array(CHUNK_SIZE);
  const fullHash = keccak256(full);
  /** A prepared file of `count` equal full chunks, made by hand so that nothing large is hashed. */
  const handMade = (count: number, change: Partial<Manifest> = {}): PreparedFile => {
    const manifest: Manifest = {
      chunkHashes: Array.from({ length: count }, () => fullHash),
      length: BigInt(count) * BigInt(CHUNK_SIZE),
      encoding: 0,
      mimeType: "application/octet-stream",
      sha256: hash("ab"),
      ...change,
    };
    return { ...manifest, bytes: full, chunks: Array.from({ length: count }, () => full), fileId: manifestId(manifest) };
  };
  /** A store that holds nothing, and clients whose sender counts what it is asked and then stops. */
  const clients = (asked: string[], registerManifest: () => Hex = () => hash("cd")): StreamClients => ({
    public: mockChain({
      chainId: instance.chainId,
      contracts: {
        [instance.addresses.contentStore]: {
          abi: contentStoreAbiForTests,
          functions: {
            chunkPointer: () => zeroAddress,
            writeChunk: () => [fullHash, artist],
            fileInfo: (fileId: Hex) => {
              throw new MockRevert("ContentFileUnknown", [fileId]);
            },
            registerManifest,
          },
        },
      },
    }),
    wallet: chainOnlyWallet(instance.chainId),
    sendTransaction: (request) => {
      asked.push(request.functionName);
      return Promise.reject(new Error("the test stops at the first transaction"));
    },
  });

  it("prepareFile refuses a file of more than 4,096 chunks", () => {
    const oneByteTooMany = new Uint8Array(MAX_CHUNKS * CHUNK_SIZE + 1);
    expect(() => prepareFile(oneByteTooMany, "application/octet-stream")).toThrow(/100,659,201 bytes.*100,659,200/);
  });

  it("storeFile asks for no transaction for a prepared file of 4,097 chunks, with or without the upload", async () => {
    const asked: string[] = [];
    const refused = { code: "INVALID_INPUT", message: expect.stringMatching(/4,097 chunks/) };
    await expect(storeFile(clients(asked), instance, handMade(MAX_CHUNKS + 1))).rejects.toMatchObject(refused);
    await expect(storeFile(clients(asked), instance, handMade(MAX_CHUNKS + 1), { upload: false })).rejects.toMatchObject(refused);
    expect(asked).toEqual([]);
  });

  it("storeFile asks for no transaction when the length does not fit the chunks, or a chunk is not the size the store takes", async () => {
    const asked: string[] = [];
    const invalid = { code: "INVALID_INPUT" };
    // Two chunks hold 24,576 to 49,150 bytes.
    await expect(storeFile(clients(asked), instance, handMade(2, { length: BigInt(CHUNK_SIZE) }))).rejects.toMatchObject(invalid);
    await expect(storeFile(clients(asked), instance, handMade(2, { length: BigInt(2 * CHUNK_SIZE + 1) }), { upload: false })).rejects.toMatchObject(invalid);
    await expect(storeFile(clients(asked), instance, handMade(1, { mimeType: "Image/PNG" }), { upload: false })).rejects.toMatchObject(invalid);
    await expect(storeFile(clients(asked), instance, handMade(1, { sha256: hash("00") }), { upload: false })).rejects.toMatchObject(invalid);
    const short = handMade(2);
    await expect(storeFile(clients(asked), instance, { ...short, chunks: [full.subarray(1), full] })).rejects.toMatchObject(invalid);
    await expect(storeFile(clients(asked), instance, { ...short, chunks: [full] })).rejects.toMatchObject(invalid);
    expect(asked).toEqual([]);
  });

  it("storeFile asks for no transaction when a chunk is not the bytes its hash names", async () => {
    const asked: string[] = [];
    // A chunk of the right size and other bytes: the store would hold it under another hash, and the file would never be complete.
    const other = new Uint8Array(CHUNK_SIZE).fill(7);
    await expect(storeFile(clients(asked), instance, { ...handMade(2), chunks: [full, other] })).rejects.toMatchObject({
      code: "INVALID_INPUT",
      message: expect.stringMatching(/Chunk 1/) as unknown,
    });
    expect(asked).toEqual([]);
  });

  it("storeFile writes no chunk when the store's own dry run refuses the manifest", async () => {
    const asked: string[] = [];
    const refusing = clients(asked, () => {
      throw new MockRevert("ContentMimeInvalid");
    });
    await expect(storeFile(refusing, instance, handMade(2))).rejects.toMatchObject({ code: "INVALID_INPUT", contractError: "ContentMimeInvalid" });
    expect(asked).toEqual([]);
  });

  it("storeFile still writes the chunks first, then registers, for a file the store takes", async () => {
    const asked: string[] = [];
    await expect(storeFile(clients(asked), instance, handMade(2))).rejects.toThrow(/first transaction/);
    expect(asked).toEqual(["writeChunk"]);
  });
});

describe("an item's proof", () => {
  const item = buildItem(protocol, draft).item;
  const hashed = itemHash(protocol, item);
  /** A proof of `depth` siblings and the root it leads to: a chain of sorted-pair hashes, as any tree gives. */
  const deep = (depth: number) => {
    const proof = Array.from({ length: depth }, (_, index) => toHex(index + 1, { size: 32 }));
    const packageRoot = proof.reduce<Hex>((node, sibling) => keccak256(node < sibling ? concat([node, sibling]) : concat([sibling, node])), itemLeaf(hashed));
    return { proof, packageRoot };
  };
  /** A registry whose dry run counts the times it is asked and refuses, which ends the preview. */
  const registry = (asked: string[]) =>
    mockChain({
      chainId: instance.chainId,
      contracts: {
        [instance.addresses.packageRegistry]: {
          abi: packageRegistryAbi,
          functions: {
            preview: () => {
              asked.push("preview");
              throw new MockRevert("InvalidLeadArtist");
            },
          },
        },
      },
    });

  it("isPackageItem is the Merkle arithmetic alone: it follows a proof of any depth", () => {
    const { proof, packageRoot } = deep(MAX_PROOF_DEPTH + 1);
    expect(isPackageItem(proof, packageRoot, hashed)).toBe(true);
  });

  it("previewCuratedItem refuses a proof of 33 nodes before it asks the registry, and signMove before it asks the wallet", async () => {
    const asked: string[] = [];
    const tooDeep = { ...deep(MAX_PROOF_DEPTH + 1), item };
    const refused = { code: "INVALID_INPUT", message: expect.stringMatching(/33 nodes.*32/) };
    await expect(previewCuratedItem(registry(asked), instance, tooDeep)).rejects.toMatchObject(refused);
    const clients: StreamClients = { public: registry(asked), wallet: chainOnlyWallet(instance.chainId, asked) };
    await expect(signMove(clients, instance, tooDeep)).rejects.toMatchObject(refused);
    expect(asked).toEqual([]);
  });

  it("previewCuratedItem takes a proof of 32 nodes to the registry", async () => {
    const asked: string[] = [];
    await expect(previewCuratedItem(registry(asked), instance, { ...deep(MAX_PROOF_DEPTH), item })).rejects.toMatchObject({ contractError: "InvalidLeadArtist" });
    expect(asked).toEqual(["preview"]);
  });
});
