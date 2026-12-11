// SPDX-License-Identifier: Apache-2.0
import { type Address, type Hex, toHex } from "viem";
import { describe, expect, it } from "vitest";

import * as sdk from "./helpers/exports.js";
import { FILE_ROLE, buildItem, cc0License, mediaHash, newArtistId, openRecord, startCuratedSale, startIndependentSale, type MediaFile, type StreamClients } from "./helpers/exports.js";
import { instance, vectors } from "./helpers/instance.js";
import { mockChain } from "./helpers/mockChain.js";
import { chainOnlyWallet } from "./helpers/wallet.js";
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
  // Typed here by hand from src/interfaces/types/Limits.sol and src/content/ContentStore.sol of
  // the contracts repository, which hold the same values at the source commit of each instance.
  it("are exported with the values of Limits.sol and ContentStore.sol", () => {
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
