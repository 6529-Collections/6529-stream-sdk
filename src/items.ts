// SPDX-License-Identifier: Apache-2.0
import { isAddressEqual, size, zeroAddress, type Address, type Hex } from "viem";

import {
  CC0_SPDX_ID,
  CURRENCY_DEFAULT,
  CURRENCY_ETH,
  DENOMINATOR,
  FILE_ROLE,
  ITEM_KIND,
  MAX_LICENSE_ID_BYTES,
  MAX_PARTIES,
  MAX_PAYEES,
  PARTY_ROLE,
  SALE_KIND,
  SEED_POLICY,
  ZERO_HASH,
} from "./constants.js";
import { FlowError } from "./errors.js";
import type { StreamProtocol } from "./instance.js";
import { mediaHash } from "./hashing/items.js";
import { assertMediaCount } from "./media.js";
import { decodePrimaryTerms, encodePrimaryTerms, type PrimaryProduct } from "./primaryTerms.js";
import type { License, MediaFile, PackageItem, Party, Payee } from "./types.js";

/** What a creator's work needs before it can be approved and minted. */
export interface WorkDraft {
  /** The lead creator's wallet: the first party, who accepts the package and signs the move. The field name is historical signed data. */
  readonly artist: Address;
  /**
   * The creator's ID from `readArtistId`. It is not always the wallet's own number, so it is
   * asked for instead of derived.
   */
  readonly artistId: bigint;
  /** The collection of the token contract; a creator's own contract has exactly one, ID 1. */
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
  /** Credited collaborators after the lead creator. Each must accept the package too. */
  readonly collaborators?: readonly Address[];
  /** The payees of the creator portion. Default: everything to the creator's account. */
  readonly payees?: readonly Payee[];
}

/** A work draft with creator wording and an explicit signed primary network share. */
export interface CreatorWorkDraft extends Omit<WorkDraft, "artist" | "artistId"> {
  /** The lead creator's canonical account ID address for Independent Stream; the signing wallet can differ. */
  readonly creator: Address;
  /** The on-chain account ID. For Independent Stream, `creator` must be `artistIdAddress(creatorId)`. */
  readonly creatorId: bigint;
  readonly product: PrimaryProduct;
  readonly primaryNetworkShare: number;
  readonly saleAdapterParams?: Hex;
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
    | "LEAD_NOT_CONTRACT_ARTIST"
    | "PAYEE_COUNT"
    | "PAYEE_NAMED_ONE_WAY"
    | "PAYEE_SHARE_ZERO"
    | "PAYEE_ORDER"
    | "PAYEE_IS_LEAD_ADDRESS"
    | "PAYEE_NOT_A_PARTY"
    | "SHARES_TOTAL"
    | "SALE_TERMS"
    | "SEED"
    | "LICENSE_ID"
    | "CONTENT_HASH"
    | "KIND"
    | "EDITION_TERMS";
  readonly message: string;
}

/** `EditionRules.MAX_PARAMS_BYTES`: the most bytes of `params` in an item's edition terms. */
const MAX_EDITION_PARAMS_BYTES = 64;

/**
 * The rules of an item that this library checks without the chain, each with its name.
 *
 * They are rules the registry of the item's contract applies when the sale starts: the package
 * registry for the curated contract, the Independent Stream registry for a creator's own.
 *
 * An item that breaks one is approved and accepted all the same. The registry refuses it
 * (`InvalidItem` or `InvalidMintRequest`, with no reason) only when the sale starts, after
 * every party has signed. Run this before anyone signs; `previewCuratedItem` also asks the
 * package registry.
 *
 * For the curated contract the rules are those of the package registry on parties, payees,
 * sale terms, seed, license ID, content hash, kind and edition terms. An original has empty
 * edition terms, and an edition master's terms name a sale kind and hold at most 64 bytes of
 * params.
 *
 * `independent: true` checks an item for a creator's own contract by the rules of the
 * Independent Stream registry, which differ:
 *
 * - the sale is in ETH, named as `CURRENCY_ETH`: the default-currency value is refused;
 * - an item has 1 to 64 payees (`MAX_PAYEES`), and a payee named by address need not be a party;
 * - a payee named by creator ID is one of the parties: a party's address, read as a number, is
 *   that ID;
 * - with `artistId`, the creator ID the contract is listed for, the first party is the address
 *   of that ID (`artistIdAddress`);
 * - the edition terms are not checked: that registry has no rule on them.
 *
 * Four more rules are applied to such an item too: party roles, a party listed once, the lead
 * creator's own address as a payee, and the seed. That registry does not ask for them.
 *
 * Not checked, because it needs more than the item:
 *
 * - the media list, which the item names only by hash (the start actions check it);
 * - that the files and the license text are registered, and that a CC0 license names the
 *   instance's CC0 text;
 * - for the curated contract, which account each party's wallet belongs to: two wallets of one
 *   account are one party there, and a payee named by creator ID is the account of a party;
 * - for a creator's own contract, that each payee named by creator ID has a payout address
 *   when the sale starts, and that the contract of an edition master has a listed editions
 *   contract.
 *
 * Contract: `_checkItem`, `_checkTerms` and `_checkParties` of
 * [`PackageRegistry`](https://github.com/6529-Collections/6529-stream/blob/83b9ac91545f678439ea8d25f875c5c0e4d6936e/src/curation/PackageRegistry.sol),
 * [`EditionRules.isValid`](https://github.com/6529-Collections/6529-stream/blob/83b9ac91545f678439ea8d25f875c5c0e4d6936e/src/editions/EditionRules.sol),
 * `_checkItem` and `_checkParties` of
 * [`IndependentStreamRegistry`](https://github.com/6529-Collections/6529-stream/blob/83b9ac91545f678439ea8d25f875c5c0e4d6936e/src/independent/IndependentStreamRegistry.sol),
 * and the payee rules of
 * [`Splits`](https://github.com/6529-Collections/6529-stream/blob/83b9ac91545f678439ea8d25f875c5c0e4d6936e/src/economics/Splits.sol).
 */
export function itemProblems(item: PackageItem, options: { readonly independent?: boolean; readonly artistId?: bigint } = {}): ItemProblem[] {
  const problems: ItemProblem[] = [];
  const add = (rule: ItemProblem["rule"], message: string) => problems.push({ rule, message });
  const { parties, payees } = item;
  const lead = parties[0]?.account;
  const independent = options.independent === true;

  if (parties.length === 0 || parties.length > MAX_PARTIES) add("PARTIES", `An item names 1 to ${MAX_PARTIES} parties.`);
  if (parties[0] && parties[0].role !== PARTY_ROLE.ARTIST) add("LEAD_ARTIST_ROLE", "The first party is the lead creator and has role 0.");
  if (parties.some((party) => party.role > PARTY_ROLE.COLLABORATOR)) add("PARTY_ROLE", "A party is a creator (0) or a collaborator (1).");
  if (new Set(parties.map((party) => party.account.toLowerCase())).size !== parties.length) add("PARTY_TWICE", "Each party is listed once.");
  if (independent && options.artistId !== undefined && lead && BigInt(lead) !== options.artistId) {
    add("LEAD_NOT_CONTRACT_ARTIST", `The first party of an item for a creator's own contract is the address of the contract's creator ID ${options.artistId} (artistIdAddress), and this item names ${lead}.`);
  }

  if (payees.length === 0 || payees.length > (independent ? MAX_PAYEES : parties.length)) {
    add("PAYEE_COUNT", independent ? `An item for a creator's own contract has 1 to ${MAX_PAYEES} payees.` : "An item has at least one payee and no more payees than parties.");
  }
  payees.forEach((payee, index) => {
    const byAddress = payee.artistId === 0n;
    if (byAddress === isAddressEqual(payee.account, zeroAddress)) {
      add("PAYEE_NAMED_ONE_WAY", `Payee ${index} must be named by creator ID or by address, exactly one of the two.`);
    }
    if (payee.share <= 0) add("PAYEE_SHARE_ZERO", `Payee ${index} has no share: every payee's share is above zero.`);
    const previous = payees[index - 1];
    if (previous) {
      const ordered = payee.artistId > previous.artistId || (payee.artistId === previous.artistId && BigInt(payee.account) > BigInt(previous.account));
      if (!ordered) add("PAYEE_ORDER", `Payee ${index} is out of order: payees are listed by creator ID, then by address, each once (use canonicalPayees).`);
    }
    if (byAddress && lead && isAddressEqual(payee.account, lead)) {
      add("PAYEE_IS_LEAD_ADDRESS", "The lead creator is paid through its account (by artistId), not at its address.");
    }
    if (byAddress && !independent && !isAddressEqual(payee.account, zeroAddress) && !parties.some((party) => isAddressEqual(party.account, payee.account))) {
      add("PAYEE_NOT_A_PARTY", `Payee ${payee.account} is not a party of the work: nobody is paid without accepting the package.`);
    }
    // The Independent Stream registry knows a party's account by its address alone.
    if (!byAddress && independent && !parties.some((party) => BigInt(party.account) === payee.artistId)) {
      add("PAYEE_NOT_A_PARTY", `Payee ${index}, creator ${payee.artistId}, is not a party of the work: a payee named by artistId is the address of one of the parties, read as a number.`);
    }
  });
  if (payees.reduce((sum, payee) => sum + payee.share, 0) !== DENOMINATOR) add("SHARES_TOTAL", "The payees' shares add up to 100,000.");

  const currencies = independent ? [CURRENCY_ETH] : [CURRENCY_ETH, CURRENCY_DEFAULT];
  if (BigInt(item.sale.saleKind) === 0n || !currencies.some((currency) => isAddressEqual(currency, item.sale.currency))) {
    add(
      "SALE_TERMS",
      independent
        ? "The sale names a sale kind, and ETH as the zero address (CURRENCY_ETH): a creator's own contract does not take the default-currency value."
        : "The sale names a sale kind, and ETH (or the default currency, which is ETH)."
    );
  }
  try {
    const primaryTerms = decodePrimaryTerms(item.sale.params, independent ? "independent" : "curated");
    if (primaryTerms.kind === "signed" && item.sale.saleKind === SALE_KIND.ENGLISH_AUCTION && size(primaryTerms.adapterParams) !== 0) {
      add("SALE_TERMS", "The current English auction takes no sale adapter params.");
    }
  } catch (error) {
    add("SALE_TERMS", error instanceof Error ? error.message : "Invalid primary sale terms.");
  }
  if (item.seedPolicy > SEED_POLICY.VRF || (item.seedPolicy === SEED_POLICY.ARTIST) !== (BigInt(item.seed) !== 0n)) {
    add("SEED", "A seed is given exactly when the seed policy is the creator's own seed.");
  }
  if (!/^[A-Za-z0-9.+-]+$/.test(item.license.spdxId) || item.license.spdxId.length > MAX_LICENSE_ID_BYTES) {
    add("LICENSE_ID", `A license ID is 1 to ${MAX_LICENSE_ID_BYTES} characters from A-Z, a-z, 0-9, ".", "+" and "-".`);
  }
  if (BigInt(item.contentHash) === 0n) add("CONTENT_HASH", "The content hash is the SHA-256 of the primary file, and is never zero.");
  if (item.kind > ITEM_KIND.EDITION_MASTER) add("KIND", "An item is an original (0) or an edition master (1).");
  // Edition terms are a rule of the package registry alone.
  if (!independent) {
    const { edition } = item;
    if (item.kind === ITEM_KIND.ORIGINAL) {
      if (edition.maxCount !== 0 || !isAddressEqual(edition.currency, zeroAddress) || BigInt(edition.saleKind) !== 0n || size(edition.params) !== 0) {
        add("EDITION_TERMS", "An original has empty edition terms: no maximum count, the zero currency, no sale kind and no params.");
      }
    } else if (BigInt(edition.saleKind) === 0n || size(edition.params) > MAX_EDITION_PARAMS_BYTES) {
      add("EDITION_TERMS", `The edition terms of an edition master name a sale kind and hold at most ${MAX_EDITION_PARAMS_BYTES} bytes of params.`);
    }
  }
  return problems;
}

/**
 * Payees in the one order the contracts accept: strictly ascending by creator ID, then by
 * address. The order carries no meaning, and the same payee twice is refused.
 *
 * Contract:
 * [`Splits`](https://github.com/6529-Collections/6529-stream/blob/83b9ac91545f678439ea8d25f875c5c0e4d6936e/src/economics/Splits.sol)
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

function assembleItem(protocol: StreamProtocol, draft: WorkDraft): BuiltItem {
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
  return { item, media };
}

/**
 * Builds the `PackageItem` of a work sold by English auction in ETH, unseeded, and the media
 * list it commits to. The item is what gets hashed, approved, signed and minted: show its
 * fields to the creator before any signature.
 *
 * Payees are put in the order the contracts accept, and the item is checked with
 * `itemProblems`: the first broken rule is thrown as a `FlowError` whose message names it. A
 * media list of more than `MAX_MEDIA_FILES` (32) files, the primary one included, is refused
 * the same way: no record can list it.
 *
 * Not checked here, because it needs the chain: for the curated contract, that a payee named by
 * creator ID is the account of one of the parties; for every contract, that the files are
 * registered. The registry refuses the item at the start of the sale otherwise.
 *
 * The item is checked by the rules of the curated contract. For a creator's own contract,
 * check it also with `itemProblems(item, { independent: true, artistId })`: there the first
 * party is the address of the contract's creator ID (`artistIdAddress`), which is not always
 * the creator's wallet.
 *
 * Contract: the `PackageItem` struct of
 * [`PackageTypes.sol`](https://github.com/6529-Collections/6529-stream/blob/83b9ac91545f678439ea8d25f875c5c0e4d6936e/src/interfaces/types/PackageTypes.sol).
 */
export function buildItem(protocol: StreamProtocol, draft: WorkDraft): BuiltItem {
  const built = assembleItem(protocol, draft);
  const problem = itemProblems(built.item)[0];
  if (problem) throw new FlowError("INVALID_INPUT", `${problem.message} (${problem.rule})`);
  return built;
}

/**
 * Build a signed item whose primary network share applies to its master and edition copies.
 *
 * Contract: the `PackageItem` struct of `PackageTypes.sol`.
 */
export function buildCreatorItem(protocol: StreamProtocol, draft: CreatorWorkDraft): BuiltItem {
  if (draft.saleAdapterParams !== undefined && size(draft.saleAdapterParams) !== 0) {
    throw new FlowError("INVALID_INPUT", "The current English auction takes no sale adapter params.");
  }
  const built = assembleItem(protocol, { ...draft, artist: draft.creator, artistId: draft.creatorId });
  const item = {
    ...built.item,
    sale: {
      ...built.item.sale,
      params: encodePrimaryTerms(draft.product, draft.primaryNetworkShare, draft.saleAdapterParams),
    },
  } satisfies PackageItem;
  const problem = itemProblems(item, { independent: draft.product === "independent", artistId: draft.creatorId })[0];
  if (problem) throw new FlowError("INVALID_INPUT", `${problem.message} (${problem.rule})`);
  return { item, media: built.media };
}

/** A CC0 license for `buildItem`, given the file ID of the CC0 text the instance stores. */
export function cc0License(cc0TextFileId: Hex): License {
  return { spdxId: CC0_SPDX_ID, textFileId: cc0TextFileId };
}
