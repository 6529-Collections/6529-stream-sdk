// SPDX-License-Identifier: Apache-2.0
import type { Address, Client, Hex } from "viem";

import { CC0_LICENSE_KEY, FILE_ROLE, ITEM_KIND } from "../constants.js";
import { displayAdvice, type DisplayAdvice } from "../display.js";
import { fetchFile, type FetchFileOptions, type FileSource } from "../files/fetch.js";
import { mediaHash } from "../hashing/items.js";
import { assertInstanceChain, contractAt, type StreamInstance } from "../instance.js";
import type { PackageItem } from "../types.js";
import type { LogScanOptions } from "./chain.js";
import { readEditionSale, type EditionSale } from "./editionSale.js";
import { parseRecord, readEdition, readTokenMetadata, type Edition, type TokenMetadata, type WorkRecord } from "./metadata.js";
import { readSale, readSaleHistory, type Sale, type SaleHistory } from "./sale.js";
import { readRoyaltyVault, type RoyaltyVault } from "./vault.js";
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
  /** How to show a file of this type without giving it power over the page (`displayAdvice`). */
  readonly display: DisplayAdvice;
}

/**
 * Where a fact on the page comes from.
 *
 * - `"contract"`: read from a contract of the instance: its name, its address, and the
 *   functions or events read.
 * - `"transaction"`: decoded from the input of one transaction (the item, from the
 *   transaction that started the first sale). `transactionHash` is that transaction;
 *   `contract` and `address` are the contract it called.
 *
 * Every kind has `contract`, `address` and `reads`, so code that shows only those keeps working.
 */
export type FactSource =
  | { readonly kind: "contract"; readonly contract: string; readonly address: Address; readonly reads: string }
  | { readonly kind: "transaction"; readonly transactionHash: Hex; readonly contract: string; readonly address: Address; readonly reads: string };

/**
 * What a page about one work shows, each part read from the chain and checked against the
 * hashes the token contract stores. See "What verified means" in the README: the checks are
 * relative to what your RPC reports the chain to hold.
 */
export interface WorkPage {
  /** The work's facts and its record, as the chain holds them now. */
  readonly work: Work;
  /**
   * The item the work was minted from: parties, payees, the license it was approved with, sale
   * and edition terms. Null when it could not be found; when present, it hashes to
   * `work.itemHash`.
   */
  readonly item: PackageItem | null;
  /** The mint: content hash, package root, seller vault, the transaction that started the first sale. */
  readonly mint: WorkMint | null;
  /** The work's files, primary first, each with its verification result and display advice. */
  readonly files: readonly WorkPageFile[];
  /**
   * The descriptive record: its file ID, the JSON once fetched and verified, its known keys
   * (`parsed`), and whether the artist can still replace it. The text is the artist's own:
   * escape it for display.
   */
  readonly record: {
    readonly fileId: Hex | null;
    readonly json: unknown;
    readonly parsed: WorkRecord | null;
    readonly check: FileCheck;
    readonly finalized: boolean;
  };
  /**
   * The metadata the token contract serves to marketplaces and wallets (`tokenURI`), for
   * comparing with the verified parts of the work page. It is the renderer's output and is not
   * verified here.
   */
  readonly metadata: TokenMetadata | null;
  /** The license now, whether it can still change, and the license the item was approved with. */
  readonly license: {
    readonly spdxId: string;
    readonly textFileId: Hex;
    readonly key: Hex;
    /** The contract's own lock flag: set when the artist gave up relicensing. */
    readonly locked: boolean;
    /**
     * Whether the license can ever change again. False for CC0 (the contract never lets a work
     * leave CC0, although it does not set the lock flag for it) and for a locked license.
     */
    readonly canChange: boolean;
    readonly atMint: { readonly spdxId: string; readonly textFileId: Hex } | null;
  } | null;
  /** The royalty on later sales, and the vault it is paid to. */
  readonly royalty: { readonly receiver: Address; readonly rate: number; readonly percent: number; readonly locked: boolean };
  /** The royalty vault: royalties are split there between the network and the seller vault. */
  readonly royaltyVault: RoyaltyVault | null;
  /** The seller vault and each payee's share and balance; null without the item. */
  readonly split: Split | null;
  /** Who is credited: the item's parties, in order, the lead artist first. */
  readonly parties: readonly { readonly account: Address; readonly role: number; readonly lead: boolean }[];
  /** The 1/1's first sale: its state now, its bids and settlement. */
  readonly sale: Sale;
  readonly saleHistory: SaleHistory;
  /** An edition master's edition sale and the edition itself (copies minted, sealed maximum, original cap: three separate numbers); null for an original. */
  readonly editionSale: EditionSale | null;
  readonly edition: Edition | null;
  /**
   * What was checked. `true`: checked and it held. `false`: checked and it FAILED: do not
   * present that part as fact. `null`: not checked (the data was not available or not fetched).
   */
  readonly checks: {
    /** The item found hashes to the item hash the token stores. Null when no item was found. */
    readonly itemMatchesToken: boolean | null;
    /** The item's content hash is the primary file's SHA-256. */
    readonly contentMatchesPrimaryFile: boolean | null;
    /** The files the record lists, with their hashes, are the media list the item commits to. */
    readonly filesMatchItem: boolean | null;
    /** The seller vault derived from the item's payees is the one the mint recorded. */
    readonly splitMatchesMint: boolean | null;
    /**
     * Every listed file and the record were fetched and verified. `false` if any failed;
     * `null` if some were not fetched (see `fetchFiles`) or the record is not open.
     */
    readonly filesVerified: boolean | null;
  };
  /** How many files (the record included) were fetched and verified, and how many there are. */
  readonly filesFetched: { readonly verified: number; readonly total: number };
  /** For each part of the page, the contract and the function or event it was read from. */
  readonly sources: Readonly<
    Record<"work" | "record" | "artist" | "item" | "mint" | "files" | "locators" | "metadata" | "split" | "royaltyVault" | "sale" | "saleHistory" | "editionSale" | "edition", FactSource>
  >;
}

export interface WorkPageOptions extends FetchFileOptions, LogScanOptions {
  /** Which files to fetch and verify: the primary one (default), all of them, or none. */
  readonly fetchFiles?: "primary" | "all" | "none";
  /** Whether to fetch and parse the descriptive record. Default: true. */
  readonly fetchRecord?: boolean;
  /** A holder whose edition balance to include. */
  readonly holder?: Address;
}

/** A record is at most this large: the contracts' own limit (`Limits.MAX_RECORD_BYTES`). */
const MAX_RECORD_BYTES = 12_288;

function reasonOf(error: unknown): readonly string[] {
  const attempts = (error as { attempts?: unknown }).attempts;
  if (Array.isArray(attempts) && attempts.length > 0) return attempts.map(String);
  return [error instanceof Error ? error.message : String(error)];
}

/**
 * What a page about one work shows, in one call: the work's facts, item, files, descriptive
 * record, marketplace metadata, vaults, sales and edition.
 *
 * The result holds:
 *
 * - the work's facts, record, license and royalty (`readWork`);
 * - the item it was minted from, proven against the item hash the token stores (`readWorkItem`);
 * - its files, fetched and checked against their file IDs (`fetchFile`), with the result and
 *   display advice per file, and the file list itself checked against the item's `mediaHash`;
 * - its descriptive record, fetched, verified and parsed;
 * - the metadata marketplaces see (`readTokenMetadata`), for comparison;
 * - the seller vault and its payees (`readSplit`), checked against the vault the mint
 *   recorded, and the royalty vault (`readRoyaltyVault`);
 * - the 1/1 sale and its history, the edition sale and the edition.
 *
 * A file that cannot be fetched or does not verify does not fail the call: it comes back with
 * `check.status === "unavailable"` and no bytes, so the page can say so. `checks` says what
 * was verified, what failed and what was not checked; `sources` names the contract and
 * function behind each part. Not included: the works of the same artist or collection
 * (`readWorks`), statements about the work (`readStatements`), and artist names (the chain
 * holds profile IDs, not names).
 *
 * Contract: `sources` in the result names the contract and function behind each part.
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
  const [work, found, mint, listed, sale, saleHistory, metadata] = await Promise.all([
    readWork(client, instance, at),
    readWorkItem(client, instance, at, options),
    readWorkMint(client, instance, at, options),
    readWorkFiles(client, instance, at),
    readSale(client, instance, at),
    readSaleHistory(client, instance, at, options),
    readTokenMetadata(client, instance, at),
  ]);
  const item = found?.item ?? null;

  const want = options.fetchFiles ?? "primary";
  const files = await Promise.all(
    listed.map(async (file): Promise<WorkPageFile> => {
      const display = displayAdvice(file.mimeType);
      if (want === "none" || (want === "primary" && file.role !== FILE_ROLE.PRIMARY)) {
        return { ...file, check: { status: "notFetched" }, bytes: null, display };
      }
      try {
        const fetched = await fetchFile(client, instance, file.fileId, { ...options, locators: options.locators ?? file.locators });
        return { ...file, check: { status: "verified", source: fetched.source, locator: fetched.locator }, bytes: fetched.bytes, display };
      } catch (error) {
        return { ...file, check: { status: "unavailable", attempts: reasonOf(error) }, bytes: null, display };
      }
    })
  );

  let recordJson: unknown = null;
  let recordCheck: FileCheck = { status: "notFetched" };
  if (work.record.opened && options.fetchRecord !== false) {
    try {
      // The record is read from the chain: a work's off-chain copies are copies of its media files.
      const fetched = await fetchFile(client, instance, work.record.recordFileId, { ...options, locators: [], maxBytes: Math.min(options.maxBytes ?? MAX_RECORD_BYTES, MAX_RECORD_BYTES) });
      recordJson = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(fetched.bytes)) as unknown;
      recordCheck = { status: "verified", source: fetched.source, locator: fetched.locator };
    } catch (error) {
      recordCheck = { status: "unavailable", attempts: reasonOf(error) };
    }
  }

  const master = work.kind === ITEM_KIND.EDITION_MASTER;
  const [split, editionSale, royaltyVault] = await Promise.all([
    item ? readSplit(client, instance, item.payees) : null,
    master ? readEditionSale(client, instance, at) : null,
    readRoyaltyVault(client, instance, at, options).catch(() => null),
  ]);
  const edition = editionSale ? await readEdition(client, instance, { editions: editionSale.editions, editionId: ref.tokenId, ...(options.holder ? { holder: options.holder } : {}) }, options) : null;

  const primary = listed.find((file) => file.role === FILE_ROLE.PRIMARY);
  const checksOfFiles = [...files.map((file) => file.check.status), ...(work.record.opened ? [recordCheck.status] : [])];
  const filesVerified =
    checksOfFiles.includes("unavailable") ? false : checksOfFiles.length > 0 && checksOfFiles.every((status) => status === "verified") ? true : null;
  const a = instance.addresses;
  const tokenContract = work.curated ? "Stream6529" : "IndependentStream6529";
  return {
    work,
    item,
    mint,
    files,
    record: {
      fileId: work.record.opened ? work.record.recordFileId : null,
      json: recordJson,
      parsed: recordCheck.status === "verified" ? parseRecord(recordJson) : null,
      check: recordCheck,
      finalized: work.record.finalized,
    },
    metadata,
    license: work.license
      ? {
          ...work.license,
          locked: work.record.licenseLocked,
          canChange: !work.record.licenseLocked && work.license.key !== CC0_LICENSE_KEY,
          atMint: item ? { spdxId: item.license.spdxId, textFileId: item.license.textFileId } : null,
        }
      : null,
    royalty: { ...work.royalty, percent: work.royalty.rate / 1_000 },
    royaltyVault,
    split,
    parties: (item?.parties ?? []).map((party, index) => ({ account: party.account, role: party.role, lead: index === 0 })),
    sale,
    saleHistory,
    editionSale,
    edition,
    checks: {
      // readWorkItem returns an item only when it hashes to the stored item hash.
      itemMatchesToken: item ? true : null,
      contentMatchesPrimaryFile: item && primary ? item.contentHash.toLowerCase() === primary.sha256.toLowerCase() : null,
      filesMatchItem:
        item && listed.length > 0
          ? mediaHash(
              instance.protocol,
              listed.map((file) => ({ fileId: file.fileId, sha256Hash: file.sha256, role: file.role }))
            ) === item.mediaHash
          : null,
      splitMatchesMint: split && mint ? split.wallet.toLowerCase() === mint.seller.toLowerCase() : null,
      filesVerified,
    },
    filesFetched: { verified: checksOfFiles.filter((status) => status === "verified").length, total: files.length + (work.record.opened ? 1 : 0) },
    sources: {
      work: { kind: "contract", contract: tokenContract, address: token, reads: "workOf, ownerOf, collectionOf" },
      record: { kind: "contract", contract: "StreamWorkFacts6529", address: a.workFacts, reads: "factsOf" },
      artist: { kind: "contract", contract: "Accounts", address: a.accounts, reads: "artist" },
      item:
        found?.source === "startTransaction"
          ? {
              kind: "transaction",
              transactionHash: found.transactionHash,
              contract: (found.calledContract && contractAt(instance, found.calledContract)?.name) ?? "a contract outside the instance",
              address: found.calledContract ?? a.englishAuction,
              reads: "calldata of the start transaction, checked against workOf().itemHash",
            }
          : { kind: "contract", contract: "StreamWorkFacts6529", address: a.workFacts, reads: "event RecordOpened, checked against workOf().itemHash" },
      mint: { kind: "contract", contract: tokenContract, address: token, reads: "event WorkMinted, tokenOfContent" },
      files: { kind: "contract", contract: "ContentStore", address: a.contentStore, reads: "fileInfo, chunkHash, isComplete, readChunk" },
      locators: { kind: "contract", contract: "WorkDelivery", address: a.workDelivery, reads: "locators" },
      metadata: { kind: "contract", contract: tokenContract, address: token, reads: "tokenURI (answered by the Renderer)" },
      split: { kind: "contract", contract: "SplitLedger", address: a.splitLedger, reads: "walletFor, releasable, released" },
      royaltyVault: { kind: "contract", contract: "SplitLedger", address: a.splitLedger, reads: "event WalletCreated, walletFor, releasable, released, isWallet" },
      sale: { kind: "contract", contract: "EnglishAuction", address: a.englishAuction, reads: "auction, auctionClock, minimumBid, pendingDelivery, refusableAt, config, paused" },
      saleHistory: { kind: "contract", contract: "EnglishAuction", address: a.englishAuction, reads: "events SaleStarted, BidPlaced, SaleSettled" },
      editionSale: { kind: "contract",
        contract: work.curated ? "UniformEditionAuction" : "IndependentEditionAuction",
        address: editionSale?.auction ?? (work.curated ? a.editionAuction : a.independentEditionAuction),
        reads: "auction, endTimes, clearing, ladder, stepTotals, abandonable, paused",
      },
      edition: { kind: "contract",
        contract: work.curated ? "StreamEditions6529" : "IndependentStreamEditions6529",
        address: editionSale?.editions ?? a.streamEditions,
        reads: "editionOf, uri, balanceOf",
      },
    },
  };
}
