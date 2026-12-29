// SPDX-License-Identifier: Apache-2.0
import type { Address, Client, Hex } from "viem";
import { getBlockNumber } from "viem/actions";

import { CC0_LICENSE_KEY, FILE_ROLE, ITEM_KIND, MAX_RECORD_BYTES } from "../constants.js";
import { displayAdvice, type DisplayAdvice } from "../display.js";
import { fetchFile, type FetchFileOptions, type FileSource } from "../files/fetch.js";
import { itemHash, mediaHash } from "../hashing/items.js";
import { assertInstanceChain, contractAt, type StreamInstance } from "../instance.js";
import type { MediaFile, PackageItem } from "../types.js";
import type { LogScanOptions } from "./chain.js";
import { readEditionSale, type EditionSale } from "./editionSale.js";
import { parseRecord, readEdition, readTokenMetadata, type Edition, type TokenMetadata, type WorkRecord } from "./metadata.js";
import { readSale, readSaleHistory, type Sale, type SaleHistory } from "./sale.js";
import type { RoyaltyVault } from "./vault.js";
import { royaltyVaultOf } from "./vaultParts.js";
import { readSplit, readWork, type Split, type Work, type WorkFile, type WorkMint } from "./work.js";
import { describeFile, itemOf, mintOf } from "./workParts.js";

/** Whether a file's bytes were fetched and checked. */
export type FileCheck =
  /** Fetched, and every byte checked against the file ID and its SHA-256. */
  | { readonly status: "verified"; readonly source: FileSource; readonly locator: string | null }
  /**
   * No bytes that match were obtained. `attempts` says what was tried. `cause` is set when the
   * file's description could not be read from the chain: nothing is then known about where the
   * file is, and `cause` is the error of that read.
   */
  | { readonly status: "unavailable"; readonly attempts: readonly string[]; readonly cause?: unknown }
  /** Not fetched, by the options given. */
  | { readonly status: "notFetched" };

/**
 * One file of a work on its page: the file ID and role the work's record lists, what the
 * content store and the delivery module say about the file, and its bytes when they were
 * fetched and verified.
 *
 * For a verified file the attributes from `sha256` to `digestKind` are those of the manifest
 * the bytes were checked against. All attributes from `sha256` to `locators` are null when the
 * file's description could not be read: `check.status` is then `"unavailable"`, and
 * `check.cause` is the error.
 */
export interface WorkPageFile {
  readonly fileId: Hex;
  /** `FILE_ROLE`: 0 primary, 1 preview, anything else auxiliary. */
  readonly role: number;
  /** SHA-256 of the decoded file, as its manifest declares it. */
  readonly sha256: Hex | null;
  /** The stored length in bytes. */
  readonly length: bigint | null;
  readonly chunkCount: number | null;
  /** `ENCODING`. */
  readonly encoding: number | null;
  readonly mimeType: string | null;
  /** 0 for a SHA-256 digest; another kind is not handled by this release. */
  readonly digestKind: number | null;
  /** True when every chunk is in the content store, so the file can be read from the chain. */
  readonly onChain: boolean | null;
  /** Registered copies elsewhere: `ar://<txid>` (kind 1) and `ipfs://<CIDv1>` (kind 2). */
  readonly locators: WorkFile["locators"] | null;
  readonly check: FileCheck;
  /** The decoded media, present only with `check.status === "verified"`. */
  readonly bytes: Uint8Array | null;
  /**
   * How to show a file of this type without giving it power over the page (`displayAdvice`).
   * For a file whose type is not known it says to offer a download.
   */
  readonly display: DisplayAdvice;
}

/** The attributes of a file whose description could not be read. */
const UNREAD = { sha256: null, length: null, chunkCount: null, encoding: null, mimeType: null, digestKind: null, onChain: null, locators: null } as const;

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
  /**
   * The block the work's facts, its record and its file list were read at: together they
   * describe one state of the chain. The sale, the vaults, the metadata and the edition are
   * each read at the latest block of their own request.
   */
  readonly blockNumber: bigint;
  /** The work's facts and its record, as the chain held them at `blockNumber`. */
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
   * (`parsed`), and whether the creator can still replace it. The text is the creator's own:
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
    /** The contract's own lock flag: set when the creator gave up relicensing. */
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
  /**
   * The royalty vault: royalties are split there between the network and the seller vault.
   * Null when it could not be read: `royaltyVaultError` is then the reason, and
   * `royalty.receiver` still names the address royalties are paid to.
   */
  readonly royaltyVault: RoyaltyVault | null;
  /**
   * Why `royaltyVault` is null: the error of its read (`HISTORY_UNAVAILABLE`, `MISMATCH`, a
   * request that failed). Null when the vault was read.
   */
  readonly royaltyVaultError: Error | null;
  /**
   * The seller vault and each payee's share and balance; null without the item.
   * `split.created` is false for a vault nobody has created yet (`createVault`).
   */
  readonly split: Split | null;
  /** Who is credited: the item's parties, in order, the lead creator first. */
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
   *
   * Each check compares the parts of this page with each other, as they are returned here.
   */
  readonly checks: {
    /** `item` hashes to `work.itemHash`. Null when no item was found. */
    readonly itemMatchesToken: boolean | null;
    /** The item's content hash is the primary file's SHA-256. Null without the item, or when that file's description could not be read. */
    readonly contentMatchesPrimaryFile: boolean | null;
    /**
     * `files`, with their hashes, are the media list the item commits to. Null without the
     * item, without files, or when a file's description could not be read.
     */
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
 * A file that cannot be described, cannot be fetched or does not verify does not fail the call:
 * it comes back with `check.status === "unavailable"` and no bytes, so the page can say so. A
 * royalty vault that cannot be read comes back null, with the reason in `royaltyVaultError`.
 * `checks` says what was verified, what failed and what was not checked; `sources` names the
 * contract and function behind each part.
 *
 * The token is asked for its facts once, at one block (`blockNumber`), together with its
 * record and its file list. The item, the mint, the files and the royalty vault are then read
 * for exactly those facts, and each check compares the parts the page returns.
 *
 * Not included: the works of the same creator or collection (`readWorks`), statements about the
 * work (`readStatements`), and creator names (the chain holds profile IDs, not names).
 *
 * A `token` other than the instance's `Stream6529` must be a contract the instance's
 * Independent Stream registry has listed. `work.listing` and `sale.listing` then say how it is
 * listed, and `sale.served` whether the auction still takes bids for it.
 *
 * Contract: `sources` in the result names the contract and function behind each part.
 *
 * @throws StreamSdkError `NOT_LISTED` if `token` is a contract the Independent Stream registry never listed.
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
  // One block for the work's facts, its record and its file list. Asked fresh: viem remembers
  // the block number for a few seconds.
  const blockNumber = await getBlockNumber(client, { cacheTime: 0 });
  const beside = Promise.all([readSale(client, instance, at), readSaleHistory(client, instance, at, options), readTokenMetadata(client, instance, at)]);
  beside.catch(() => undefined);
  // The work's own refusal comes first: a contract the registry never listed, or a token never
  // minted, is reported as that, whatever else fails for the address.
  const work = await readWork(client, instance, at, { blockNumber });
  const [sale, saleHistory, metadata] = await beside;
  // The mint and the item are proven against the item hash of this `work`, and the files are
  // the ones its record lists: the token is not asked a second time.
  const minted = mintOf(client, instance, token, ref.tokenId, { itemHash: work.itemHash, blockNumber, burned: work.owner === null }, options);
  const [mint, found, described] = await Promise.all([
    minted,
    itemOf(client, instance, token, ref.tokenId, work.itemHash, () => minted, options),
    Promise.all(
      work.media.map((file) =>
        describeFile(client, instance, token, ref.tokenId, file, blockNumber).then(
          (listed) => ({ file, listed, error: undefined }),
          (error: unknown) => ({ file, listed: null, error })
        )
      )
    ),
  ]);
  const item = found?.item ?? null;

  const want = options.fetchFiles ?? "primary";
  const files = await Promise.all(
    described.map(async ({ file, listed, error }): Promise<WorkPageFile> => {
      if (listed === null) {
        // The record lists the file. What the store and the delivery module say about it is not known.
        return { ...file, ...UNREAD, check: { status: "unavailable", attempts: reasonOf(error), cause: error }, bytes: null, display: displayAdvice("") };
      }
      const display = displayAdvice(listed.mimeType);
      if (want === "none" || (want === "primary" && listed.role !== FILE_ROLE.PRIMARY)) {
        return { ...listed, check: { status: "notFetched" }, bytes: null, display };
      }
      try {
        const fetched = await fetchFile(client, instance, listed.fileId, { ...options, locators: options.locators ?? listed.locators });
        // The bytes were checked against this manifest, and the manifest against the file ID:
        // it describes the file, whatever the listing said.
        const proven = fetched.manifest;
        return {
          ...listed,
          sha256: proven.sha256,
          length: proven.length,
          chunkCount: proven.chunkHashes.length,
          encoding: proven.encoding,
          mimeType: proven.mimeType,
          digestKind: proven.digestKind,
          check: { status: "verified", source: fetched.source, locator: fetched.locator },
          bytes: fetched.bytes,
          display: displayAdvice(proven.mimeType),
        };
      } catch (error) {
        return { ...listed, check: { status: "unavailable", attempts: reasonOf(error) }, bytes: null, display };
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
  const [split, editionSale, royalty] = await Promise.all([
    item ? readSplit(client, instance, item.payees) : null,
    master ? readEditionSale(client, instance, at) : null,
    // The vault of the receiver this `work` names. Its failure is kept: the page is a page
    // without the vault, and it says why the vault is missing.
    royaltyVaultOf(client, instance, { token, tokenId: ref.tokenId, receiver: work.royalty.receiver }, options).then(
      (vault) => ({ vault, error: null }),
      (error: unknown) => ({ vault: null, error: error instanceof Error ? error : new Error(String(error)) })
    ),
  ]);
  const edition = editionSale ? await readEdition(client, instance, { editions: editionSale.editions, editionId: ref.tokenId, ...(options.holder ? { holder: options.holder } : {}) }, options) : null;

  const primary = files.find((file) => file.role === FILE_ROLE.PRIMARY);
  // The media list of this page: complete only when every file's SHA-256 is known.
  const media: MediaFile[] = [];
  for (const file of files) {
    if (file.sha256 !== null) media.push({ fileId: file.fileId, sha256Hash: file.sha256, role: file.role });
  }
  const checksOfFiles = [...files.map((file) => file.check.status), ...(work.record.opened ? [recordCheck.status] : [])];
  const filesVerified =
    checksOfFiles.includes("unavailable") ? false : checksOfFiles.length > 0 && checksOfFiles.every((status) => status === "verified") ? true : null;
  const a = instance.addresses;
  const tokenContract = work.curated ? "Stream6529" : "IndependentStream6529";
  return {
    blockNumber,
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
    royaltyVault: royalty.vault,
    royaltyVaultError: royalty.error,
    split,
    parties: (item?.parties ?? []).map((party, index) => ({ account: party.account, role: party.role, lead: index === 0 })),
    sale,
    saleHistory,
    editionSale,
    edition,
    checks: {
      // Each check is computed from the objects returned here.
      itemMatchesToken: item ? itemHash(instance.protocol, item) === work.itemHash : null,
      contentMatchesPrimaryFile: item && primary && primary.sha256 !== null ? item.contentHash.toLowerCase() === primary.sha256.toLowerCase() : null,
      filesMatchItem: item && files.length > 0 && media.length === files.length ? mediaHash(instance.protocol, media) === item.mediaHash : null,
      splitMatchesMint: split && mint ? split.wallet.toLowerCase() === mint.seller.toLowerCase() : null,
      filesVerified,
    },
    filesFetched: { verified: checksOfFiles.filter((status) => status === "verified").length, total: files.length + (work.record.opened ? 1 : 0) },
    sources: {
      work: { kind: "contract", contract: tokenContract, address: token, reads: work.curated ? "workOf, ownerOf, collectionOf" : "workOf, ownerOf, collectionOf; the listing: IndependentStreamRegistry.entry" },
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
      split: { kind: "contract", contract: "SplitLedger", address: a.splitLedger, reads: "walletFor, isWallet, releasable, released" },
      royaltyVault: {
        kind: "contract",
        contract: "SplitLedger",
        address: a.splitLedger,
        reads: "event WalletCreated, walletFor, releasable, released, isWallet; for a vault nobody has created: network, EnglishAuction.auction, EconomicsResolver.networkFeeRecipient",
      },
      sale: {
        kind: "contract",
        contract: "EnglishAuction",
        address: a.englishAuction,
        reads: work.curated
          ? "auction, auctionClock, minimumBid, pendingDelivery, refusableAt, config, paused"
          : "auction, auctionClock, minimumBid, pendingDelivery, refusableAt, config, paused; the listing and whether the auction serves the contract: IndependentStreamRegistry.entry, StreamDirectory6529.moduleOf, isActive of the module it names",
      },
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
