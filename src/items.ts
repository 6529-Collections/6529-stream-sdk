// SPDX-License-Identifier: Apache-2.0
import { isAddressEqual, zeroAddress, type Address, type Hex } from "viem";

import {
  CC0_SPDX_ID,
  CURRENCY_DEFAULT,
  CURRENCY_ETH,
  DENOMINATOR,
  FILE_ROLE,
  ITEM_KIND,
  MAX_LICENSE_ID_BYTES,
  MAX_PARTIES,
  PARTY_ROLE,
  SALE_KIND,
  SEED_POLICY,
  ZERO_HASH,
} from "./constants.js";
import { FlowError } from "./errors.js";
import type { StreamProtocol } from "./instance.js";
import { mediaHash } from "./hashing/items.js";
import { assertMediaCount } from "./media.js";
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

/** One rule an item breaks: a stable name, and a sentence for people. */
export interface ItemProblem {
  readonly rule:
    | "PARTIES"
    | "LEAD_ARTIST_ROLE"
    | "PARTY_ROLE"
    | "PARTY_TWICE"
    | "PAYEE_COUNT"
    | "PAYEE_NAMED_ONE_WAY"
    | "PAYEE_SHARE_ZERO"
    | "PAYEE_ORDER"
    | "PAYEE_IS_LEAD_ADDRESS"
    | "PAYEE_NOT_A_PARTY"
    | "SHARES_TOTAL"
    | "SALE_TERMS"
    | "SEED"
    | "LICENSE_ID";
  readonly message: string;
}

/**
 * The rules of an item that can be checked without the chain, each with its name: the ones the
 * package registry enforces when a sale starts.
 *
 * An item that breaks one is approved and accepted all the same. The registry refuses it
 * (`InvalidItem`, with no reason) only when the sale starts, after every party has signed. Run
 * this before anyone signs; `previewCuratedItem` also asks the registry.
 *
 * `independent: true` checks an item for an artist's own contract, where a payee named by
 * address need not be a party.
 *
 * Contract: `_checkItem` of
 * [`PackageRegistry`](https://github.com/6529-Collections/6529-stream/blob/75eb69772d29c743aee15b0f1cc39ea689613da1/src/curation/PackageRegistry.sol)
 * and the payee order of
 * [`Splits`](https://github.com/6529-Collections/6529-stream/blob/75eb69772d29c743aee15b0f1cc39ea689613da1/src/economics/Splits.sol).
 */
export function itemProblems(item: PackageItem, options: { readonly independent?: boolean } = {}): ItemProblem[] {
  const problems: ItemProblem[] = [];
  const add = (rule: ItemProblem["rule"], message: string) => problems.push({ rule, message });
  const { parties, payees } = item;
  const lead = parties[0]?.account;

  if (parties.length === 0 || parties.length > MAX_PARTIES) add("PARTIES", `An item names 1 to ${MAX_PARTIES} parties.`);
  if (parties[0] && parties[0].role !== PARTY_ROLE.ARTIST) add("LEAD_ARTIST_ROLE", "The first party is the lead artist and has the artist role.");
  if (parties.some((party) => party.role > PARTY_ROLE.COLLABORATOR)) add("PARTY_ROLE", "A party is an artist (0) or a collaborator (1).");
  if (new Set(parties.map((party) => party.account.toLowerCase())).size !== parties.length) add("PARTY_TWICE", "Each party is listed once.");

  if (payees.length === 0 || (!options.independent && payees.length > parties.length)) {
    add("PAYEE_COUNT", "An item has at least one payee and no more payees than parties.");
  }
  payees.forEach((payee, index) => {
    const byAddress = payee.artistId === 0n;
    if (byAddress === isAddressEqual(payee.account, zeroAddress)) {
      add("PAYEE_NAMED_ONE_WAY", `Payee ${index} must be named by artist ID or by address, exactly one of the two.`);
    }
    if (payee.share <= 0) add("PAYEE_SHARE_ZERO", `Payee ${index} has no share: every payee's share is above zero.`);
    const previous = payees[index - 1];
    if (previous) {
      const ordered = payee.artistId > previous.artistId || (payee.artistId === previous.artistId && BigInt(payee.account) > BigInt(previous.account));
      if (!ordered) add("PAYEE_ORDER", `Payee ${index} is out of order: payees are listed by artist ID, then by address, each once (use canonicalPayees).`);
    }
    if (byAddress && lead && isAddressEqual(payee.account, lead)) {
      add("PAYEE_IS_LEAD_ADDRESS", "The lead artist is paid through its account (by artist ID), not at its address.");
    }
    if (byAddress && !options.independent && !isAddressEqual(payee.account, zeroAddress) && !parties.some((party) => isAddressEqual(party.account, payee.account))) {
      add("PAYEE_NOT_A_PARTY", `Payee ${payee.account} is not a party of the work: nobody is paid without accepting the package.`);
    }
  });
  if (payees.reduce((sum, payee) => sum + payee.share, 0) !== DENOMINATOR) add("SHARES_TOTAL", "The payees' shares add up to 100,000.");

  if (BigInt(item.sale.saleKind) === 0n || ![CURRENCY_ETH, CURRENCY_DEFAULT].some((currency) => isAddressEqual(currency, item.sale.currency))) {
    add("SALE_TERMS", "The sale names a sale kind, and ETH (or the default currency, which is ETH).");
  }
  if (item.seedPolicy > SEED_POLICY.VRF || (item.seedPolicy === SEED_POLICY.ARTIST) !== (BigInt(item.seed) !== 0n)) {
    add("SEED", "A seed is given exactly when the seed policy is the artist's own seed.");
  }
  if (!/^[A-Za-z0-9.+-]+$/.test(item.license.spdxId) || item.license.spdxId.length > MAX_LICENSE_ID_BYTES) {
    add("LICENSE_ID", `A license ID is 1 to ${MAX_LICENSE_ID_BYTES} characters from A-Z, a-z, 0-9, ".", "+" and "-".`);
  }
  return problems;
}

/**
 * Payees in the one order the contracts accept: strictly ascending by artist ID, then by
 * address. The order carries no meaning, and the same payee twice is refused.
 *
 * Contract:
 * [`Splits`](https://github.com/6529-Collections/6529-stream/blob/75eb69772d29c743aee15b0f1cc39ea689613da1/src/economics/Splits.sol)
 * (`PayeesNotCanonical`), and `PackageRegistry`'s check of an item's payees.
 */
export function canonicalPayees(payees: readonly Payee[]): Payee[] {
  const sorted = [...payees].sort((a, b) => {
    if (a.artistId !== b.artistId) return a.artistId < b.artistId ? -1 : 1;
    const [aAccount, bAccount] = [BigInt(a.account), BigInt(b.account)];
    return aAccount < bAccount ? -1 : aAccount > bAccount ? 1 : 0;
  });
  sorted.forEach((payee, index) => {
    const previous = sorted[index - 1];
    if (previous && previous.artistId === payee.artistId && BigInt(previous.account) === BigInt(payee.account)) {
      throw new FlowError("INVALID_INPUT", "The same payee is listed twice.");
    }
  });
  return sorted;
}

/**
 * Builds the `PackageItem` of a work sold by English auction in ETH, unseeded, and the media
 * list it commits to. The item is what gets hashed, approved, signed and minted: show its
 * fields to the artist before any signature.
 *
 * Payees are put in the order the contracts accept, and the item is checked with
 * `itemProblems`: the first broken rule is thrown as a `FlowError` whose message names it. A
 * media list of more than `MAX_MEDIA_FILES` (32) files, the primary one included, is refused
 * the same way: no record can list it.
 *
 * Not checked here, because it needs the chain: that a payee named by artist ID is the account
 * of one of the parties, and that the files are registered. The registry refuses the item at
 * the start of the sale otherwise.
 *
 * Contract: the `PackageItem` struct of
 * [`PackageTypes.sol`](https://github.com/6529-Collections/6529-stream/blob/75eb69772d29c743aee15b0f1cc39ea689613da1/src/interfaces/types/PackageTypes.sol).
 */
export function buildItem(protocol: StreamProtocol, draft: WorkDraft): BuiltItem {
  const media: MediaFile[] = [
    { fileId: draft.primary.fileId, sha256Hash: draft.primary.sha256, role: FILE_ROLE.PRIMARY },
    ...(draft.otherMedia ?? []),
  ];
  if (media.slice(1).some((file) => file.role === FILE_ROLE.PRIMARY)) {
    throw new FlowError("INVALID_INPUT", "A work has exactly one primary file, and it comes first.");
  }
  assertMediaCount(media);
  const parties: Party[] = [
    { account: draft.artist, role: PARTY_ROLE.ARTIST },
    ...(draft.collaborators ?? []).map((account) => ({ account, role: PARTY_ROLE.COLLABORATOR })),
  ];
  const item: PackageItem = {
    kind: draft.edition ? ITEM_KIND.EDITION_MASTER : ITEM_KIND.ORIGINAL,
    collectionId: draft.collectionId,
    contentHash: draft.primary.sha256,
    mediaHash: mediaHash(protocol, media),
    recordFileId: draft.recordFileId,
    parties,
    payees: canonicalPayees(draft.payees ?? [{ artistId: draft.artistId, account: zeroAddress, share: DENOMINATOR }]),
    license: draft.license,
    seedPolicy: SEED_POLICY.NONE,
    seed: ZERO_HASH,
    sale: { saleKind: SALE_KIND.ENGLISH_AUCTION, currency: CURRENCY_ETH, params: "0x" },
    edition: draft.edition
      ? { maxCount: draft.edition.maxCount, currency: CURRENCY_ETH, saleKind: SALE_KIND.UNIFORM_AUCTION, params: "0x" }
      : { maxCount: 0, currency: CURRENCY_ETH, saleKind: ZERO_HASH, params: "0x" },
  };
  const problem = itemProblems(item)[0];
  if (problem) throw new FlowError("INVALID_INPUT", `${problem.message} (${problem.rule})`);
  return { item, media };
}

/** A CC0 license for `buildItem`, given the file ID of the CC0 text the instance stores. */
export function cc0License(cc0TextFileId: Hex): License {
  return { spdxId: CC0_SPDX_ID, textFileId: cc0TextFileId };
}
