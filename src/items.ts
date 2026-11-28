// SPDX-License-Identifier: Apache-2.0
import { encodeAbiParameters, isAddressEqual, keccak256, zeroAddress, type Address, type Hex } from "viem";

import { CC0_SPDX_ID, CURRENCY_ETH, DENOMINATOR, FILE_ROLE, ITEM_KIND, PARTY_ROLE, SALE_KIND, SEED_POLICY, ZERO_HASH } from "./constants.js";
import { FlowError } from "./errors.js";
import type { StreamProtocol } from "./instance.js";
import { mediaHash } from "./hashing/items.js";
import type { License, MediaFile, PackageItem, Party, Payee } from "./types.js";

/** What a work by one artist needs before it can be approved and minted. */
export interface WorkDraft {
  /** The lead artist's wallet: the first party, who accepts the package and signs the move. */
  readonly artist: Address;
  /**
   * The artist's ID from `readArtistId`. It is not always the wallet's own number, so it is
   * asked for instead of derived.
   */
  readonly artistId: bigint;
  /** The collection of the token contract; an artist's own contract has exactly one, ID 1. */
  readonly collectionId: bigint;
  /** The primary media file: its content-store file ID and the SHA-256 of the decoded file. */
  readonly primary: { readonly fileId: Hex; readonly sha256: Hex };
  /** Further files the work loads, in order, each with its `FILE_ROLE` (1 preview, 2 auxiliary). */
  readonly otherMedia?: readonly MediaFile[];
  /** The file ID of the descriptive record (JSON). */
  readonly recordFileId: Hex;
  /** The license. For CC0 use `CC0-1.0` with `StreamWorkFacts6529.cc0TextFileId()`. */
  readonly license: License;
  /** Present for an edition master. `maxCount` 0 means no cap on the number of copies. */
  readonly edition?: { readonly maxCount: number };
  /** Credited collaborators after the lead artist. Each must accept the package too. */
  readonly collaborators?: readonly Address[];
  /** The payees of the artist portion. Default: everything to the artist's account. */
  readonly payees?: readonly Payee[];
}

/** An item and the media list its `mediaHash` commits to. */
export interface BuiltItem {
  readonly item: PackageItem;
  readonly media: readonly MediaFile[];
}

/**
 * Builds the `PackageItem` of a work sold by English auction in ETH, unseeded, and the media
 * list it commits to. The item is what gets hashed, approved, signed and minted: show its
 * fields to the artist before any signature.
 *
 * Checked here, as the contracts check them: shares sum to 100,000, every payee is a party,
 * and parties are distinct.
 *
 * Contract: the `PackageItem` struct of [`PackageTypes.sol`](https://github.com/6529-Collections/6529-stream/blob/034b31312eea83222b65489d0dad5913bedafb50/src/interfaces/types/PackageTypes.sol).
 */
export function buildItem(protocol: StreamProtocol, draft: WorkDraft): BuiltItem {
  const media: MediaFile[] = [
    { fileId: draft.primary.fileId, sha256Hash: draft.primary.sha256, role: FILE_ROLE.PRIMARY },
    ...(draft.otherMedia ?? []),
  ];
  if (media.slice(1).some((file) => file.role === FILE_ROLE.PRIMARY)) {
    throw new FlowError("INVALID_INPUT", "A work has exactly one primary file, and it comes first.");
  }
  const parties: Party[] = [
    { account: draft.artist, role: PARTY_ROLE.ARTIST },
    ...(draft.collaborators ?? []).map((account) => ({ account, role: PARTY_ROLE.COLLABORATOR })),
  ];
  if (new Set(parties.map((party) => party.account.toLowerCase())).size !== parties.length) {
    throw new FlowError("INVALID_INPUT", "Each party of a work is listed once.");
  }
  const payees: readonly Payee[] = draft.payees ?? [{ artistId: draft.artistId, account: zeroAddress, share: DENOMINATOR }];
  if (payees.reduce((sum, payee) => sum + payee.share, 0) !== DENOMINATOR) {
    throw new FlowError("INVALID_INPUT", "The payees' shares must add up to 100,000.");
  }
  for (const payee of payees) {
    const byAccount = payee.artistId === 0n;
    if (byAccount === isAddressEqual(payee.account, zeroAddress)) {
      throw new FlowError("INVALID_INPUT", "A payee is named by artist ID or by address, exactly one of the two.");
    }
    if (byAccount && !parties.some((party) => isAddressEqual(party.account, payee.account))) {
      throw new FlowError("INVALID_INPUT", `Payee ${payee.account} is not a party of the work.`);
    }
  }
  const item: PackageItem = {
    kind: draft.edition ? ITEM_KIND.EDITION_MASTER : ITEM_KIND.ORIGINAL,
    collectionId: draft.collectionId,
    contentHash: draft.primary.sha256,
    mediaHash: mediaHash(protocol, media),
    recordFileId: draft.recordFileId,
    parties,
    payees,
    license: draft.license,
    seedPolicy: SEED_POLICY.NONE,
    seed: ZERO_HASH,
    sale: { saleKind: SALE_KIND.ENGLISH_AUCTION, currency: CURRENCY_ETH, params: "0x" },
    edition: draft.edition
      ? { maxCount: draft.edition.maxCount, currency: CURRENCY_ETH, saleKind: SALE_KIND.UNIFORM_AUCTION, params: "0x" }
      : { maxCount: 0, currency: CURRENCY_ETH, saleKind: ZERO_HASH, params: "0x" },
  };
  return { item, media };
}

/** A CC0 license for `buildItem`, given the file ID of the CC0 text the instance stores. */
export function cc0License(cc0TextFileId: Hex): License {
  return { spdxId: CC0_SPDX_ID, textFileId: cc0TextFileId };
}

/**
 * Placeholder profile fields for a test account: the values the 6529-stream test flows use.
 * FOR TEST INSTANCES ONLY. A real account's `profileId` is its 6529 profile ID and
 * `profileDocHash` the hash of its profile document; the first acceptance or listing stores
 * them for good.
 */
export function testProfile(account: Address): { profileId: Hex; profileDocHash: Hex } {
  const hash = (label: string) => keccak256(encodeAbiParameters([{ type: "string" }, { type: "address" }], [label, account]));
  return { profileId: hash("6529 profile"), profileDocHash: hash("6529 profile document") };
}
