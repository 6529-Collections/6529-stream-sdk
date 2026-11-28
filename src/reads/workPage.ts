// SPDX-License-Identifier: Apache-2.0
import type { Address, Client, Hex } from "viem";

import { DENOMINATOR, FILE_ROLE, ITEM_KIND } from "../constants.js";
import { fetchFile, fetchRecord, type FetchFileOptions, type FileSource } from "../files/fetch.js";
import { assertInstanceChain, type StreamInstance } from "../instance.js";
import type { PackageItem } from "../types.js";
import type { LogScanOptions } from "./chain.js";
import { readEditionSale, type EditionSale } from "./editionSale.js";
import { readSale, readSaleHistory, type Sale, type SaleHistory } from "./sale.js";
import { readSplit, readWork, readWorkFiles, readWorkItem, readWorkMint, type Split, type Work, type WorkFile, type WorkMint } from "./work.js";

/** Whether a file's bytes were fetched and checked. */
export type FileCheck =
  /** Fetched, and every byte checked against the file ID and its SHA-256. */
  | { readonly status: "verified"; readonly source: FileSource; readonly locator: string | null }
  /** No source served bytes that match. `attempts` says what was tried. */
  | { readonly status: "unavailable"; readonly attempts: readonly string[] }
  /** Not fetched, by the options given. */
  | { readonly status: "notFetched" };

/** One file of a work, with its bytes when they were fetched and verified. */
export interface WorkPageFile extends WorkFile {
  readonly check: FileCheck;
  /** The decoded media, present only with `check.status === "verified"`. */
  readonly bytes: Uint8Array | null;
}

/** Where a fact on the page comes from: the contract, its address on this instance, and the function or event. */
export interface FactSource {
  readonly contract: string;
  readonly address: Address;
  readonly reads: string;
}

/** Everything a page about one work shows, each part read from the chain and checked. */
export interface WorkPage {
  /** The work's permanent facts and its record. */
  readonly work: Work;
  /**
   * The item the work was minted from: parties, payees, the license it was approved with, sale
   * and edition terms. Null when it could not be found; when present, it hashes to
   * `work.itemHash`.
   */
  readonly item: PackageItem | null;
  /** The mint: content hash, package root, seller vault, the transaction that started the first sale. */
  readonly mint: WorkMint | null;
  /** The work's files, primary first, each with its verification result. */
  readonly files: readonly WorkPageFile[];
  /**
   * The descriptive record: its file ID, the parsed JSON once fetched and verified, and whether
   * the artist can still replace it. The JSON is the artist's own text: escape it for display.
   */
  readonly record: {
    readonly fileId: Hex | null;
    readonly json: unknown;
    readonly check: FileCheck;
    readonly finalized: boolean;
  };
  /** The license now, whether it can still change, and the license the item was approved with. */
  readonly license: {
    readonly spdxId: string;
    readonly textFileId: Hex;
    readonly key: Hex;
    readonly locked: boolean;
    readonly atMint: { readonly spdxId: string; readonly textFileId: Hex } | null;
  } | null;
  /** The royalty on later sales. */
  readonly royalty: { readonly receiver: Address; readonly rate: number; readonly percent: number; readonly locked: boolean };
  /** The seller vault and each payee's share and balance; null without the item. */
  readonly split: Split | null;
  /** Who is credited: the item's parties, in order, the lead artist first. */
  readonly parties: readonly { readonly account: Address; readonly role: number; readonly lead: boolean }[];
  /** The 1/1's first sale: how it ended, its state now, its bids and settlement. */
  readonly sale: Sale;
  readonly saleHistory: SaleHistory;
  /** The edition sale of an edition master; null for an original, or with no editions contract. */
  readonly editionSale: EditionSale | null;
  /** What was checked, and whether it held. A false value means the page should not present that part as fact. */
  readonly checks: {
    /** The item found hashes to the item hash the token stores. */
    readonly itemMatchesToken: boolean;
    /** The item's content hash is the primary file's SHA-256. */
    readonly contentMatchesPrimaryFile: boolean | null;
    /** The seller vault derived from the item's payees is the one the mint recorded. */
    readonly splitMatchesMint: boolean | null;
    /** Every file that was fetched verified. */
    readonly filesVerified: boolean;
  };
  /** For each part of the page, the contract and the function or event it was read from. */
  readonly sources: Readonly<Record<"work" | "record" | "artist" | "item" | "mint" | "files" | "locators" | "split" | "sale" | "saleHistory" | "editionSale", FactSource>>;
}

export interface WorkPageOptions extends FetchFileOptions, LogScanOptions {
  /** Which files to fetch and verify: the primary one (default), all of them, or none. */
  readonly fetchFiles?: "primary" | "all" | "none";
  /** Whether to fetch and parse the descriptive record. Default: true. */
  readonly fetchRecord?: boolean;
}

function reasonOf(error: unknown): readonly string[] {
  const attempts = (error as { attempts?: unknown }).attempts;
  if (Array.isArray(attempts) && attempts.length > 0) return attempts.map(String);
  return [error instanceof Error ? error.message : String(error)];
}

/**
 * Everything a page about one work needs, in one call, each part verified:
 *
 * - the work's facts, record, license and royalty (`readWork`);
 * - the item it was minted from, proven against the item hash the token stores (`readWorkItem`);
 * - its files, fetched and checked byte for byte (`fetchFile`), with the result per file;
 * - its descriptive record, fetched, verified and parsed;
 * - the seller vault and its payees (`readSplit`), checked against the vault the mint recorded;
 * - the 1/1 sale and its history, and the edition sale.
 *
 * A file that cannot be fetched or does not verify does not fail the call: it comes back with
 * `check.status === "unavailable"` and no bytes, so the page can say so. `sources` names the
 * contract and function behind each part, for a page that shows where its facts come from.
 *
 * Contract: see `sources` in the result, and each read function named above.
 *
 * @throws StreamSdkError `NO_SUCH_WORK` if the token was never minted.
 */
export async function readWorkPage(
  client: Client,
  instance: StreamInstance,
  ref: { readonly token?: Address; readonly tokenId: bigint },
  options: WorkPageOptions = {}
): Promise<WorkPage> {
  await assertInstanceChain(client, instance);
  const token = ref.token ?? instance.addresses.stream;
  const at = { token, tokenId: ref.tokenId };
  const [work, found, mint, listed, sale, saleHistory] = await Promise.all([
    readWork(client, instance, at),
    readWorkItem(client, instance, at, options),
    readWorkMint(client, instance, at, options),
    readWorkFiles(client, instance, at),
    readSale(client, instance, at),
    readSaleHistory(client, instance, at, options),
  ]);
  const item = found?.item ?? null;

  const want = options.fetchFiles ?? "primary";
  const files = await Promise.all(
    listed.map(async (file): Promise<WorkPageFile> => {
      if (want === "none" || (want === "primary" && file.role !== FILE_ROLE.PRIMARY)) {
        return { ...file, check: { status: "notFetched" }, bytes: null };
      }
      try {
        const fetched = await fetchFile(client, instance, file.fileId, { ...options, locators: options.locators ?? file.locators });
        return { ...file, check: { status: "verified", source: fetched.source, locator: fetched.locator }, bytes: fetched.bytes };
      } catch (error) {
        return { ...file, check: { status: "unavailable", attempts: reasonOf(error) }, bytes: null };
      }
    })
  );

  let recordJson: unknown = null;
  let recordCheck: FileCheck = { status: "notFetched" };
  if (work.record.opened && options.fetchRecord !== false) {
    try {
      recordJson = await fetchRecord(client, instance, work.record.recordFileId, options);
      recordCheck = { status: "verified", source: "onchain", locator: null };
    } catch (error) {
      recordCheck = { status: "unavailable", attempts: reasonOf(error) };
    }
  }

  const [split, editionSale] = await Promise.all([
    item ? readSplit(client, instance, item.payees) : null,
    work.kind === ITEM_KIND.EDITION_MASTER ? readEditionSale(client, instance, at) : null,
  ]);

  const primary = listed.find((file) => file.role === FILE_ROLE.PRIMARY);
  const a = instance.addresses;
  return {
    work,
    item,
    mint,
    files,
    record: {
      fileId: work.record.opened ? work.record.recordFileId : null,
      json: recordJson,
      check: recordCheck,
      finalized: work.record.finalized,
    },
    license: work.license
      ? {
          ...work.license,
          locked: work.record.licenseLocked,
          atMint: item ? { spdxId: item.license.spdxId, textFileId: item.license.textFileId } : null,
        }
      : null,
    royalty: { ...work.royalty, percent: (work.royalty.rate / DENOMINATOR) * 100 },
    split,
    parties: (item?.parties ?? []).map((party, index) => ({ account: party.account, role: party.role, lead: index === 0 })),
    sale,
    saleHistory,
    editionSale,
    checks: {
      // readWorkItem returns an item only when it hashes to the stored item hash.
      itemMatchesToken: item !== null,
      contentMatchesPrimaryFile: item && primary ? item.contentHash.toLowerCase() === primary.sha256.toLowerCase() : null,
      splitMatchesMint: split && mint ? split.wallet.toLowerCase() === mint.seller.toLowerCase() : null,
      filesVerified: files.every((file) => file.check.status !== "unavailable") && recordCheck.status !== "unavailable",
    },
    sources: {
      work: { contract: work.curated ? "Stream6529" : "IndependentStream6529", address: token, reads: "workOf, ownerOf, collectionOf" },
      record: { contract: "StreamWorkFacts6529", address: a.workFacts, reads: "factsOf" },
      artist: { contract: "Accounts", address: a.accounts, reads: "artist" },
      item: {
        contract: found?.source === "startTransaction" ? "EnglishAuction" : "StreamWorkFacts6529",
        address: found?.source === "startTransaction" ? a.englishAuction : a.workFacts,
        reads: found?.source === "startTransaction" ? "calldata of the start transaction, checked against workOf().itemHash" : "event RecordOpened, checked against workOf().itemHash",
      },
      mint: { contract: work.curated ? "Stream6529" : "IndependentStream6529", address: token, reads: "event WorkMinted, tokenOfContent" },
      files: { contract: "ContentStore", address: a.contentStore, reads: "fileInfo, chunkHash, isComplete, readChunk" },
      locators: { contract: "WorkDelivery", address: a.workDelivery, reads: "locators" },
      split: { contract: "SplitLedger", address: a.splitLedger, reads: "walletFor, releasable, released" },
      sale: { contract: "EnglishAuction", address: a.englishAuction, reads: "auction, auctionClock, minimumBid, pendingDelivery, refusableAt, config, paused" },
      saleHistory: { contract: "EnglishAuction", address: a.englishAuction, reads: "events SaleStarted, BidPlaced, SaleSettled" },
      editionSale: {
        contract: work.curated ? "UniformEditionAuction" : "IndependentEditionAuction",
        address: editionSale?.auction ?? (work.curated ? a.editionAuction : a.independentEditionAuction),
        reads: "auction, endTimes, clearing, ladder, stepTotals, abandonable, paused",
      },
    },
  };
}
