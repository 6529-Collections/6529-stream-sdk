// SPDX-License-Identifier: Apache-2.0
import { getAbiItem, isAddressEqual, type Address, type Client, type Hex } from "viem";
import { readContract } from "viem/actions";

import { stream6529Abi } from "../generated/abis/Stream6529.js";
import { statementLogAbi } from "../generated/abis/StatementLog.js";
import { streamEditions6529Abi } from "../generated/abis/StreamEditions6529.js";
import { statementSubjectKey } from "../hashing/ids.js";
import { assertInstanceChain, type StreamInstance } from "../instance.js";
import { orOnRevert, scanEvents, type LogScanOptions } from "./chain.js";
import type { WorkRef } from "./work.js";

/** A descriptive record, as far as its keys are the ones the renderer reads. */
export interface WorkRecord {
  readonly name: string | null;
  readonly description: string | null;
  readonly artists: readonly string[];
  readonly year: number | null;
  readonly medium: string | null;
  readonly dimensions: string | null;
  readonly attributes: readonly { readonly trait_type: string; readonly value: string | number; readonly display_type?: string; readonly max_value?: number }[];
  readonly dependencies: readonly unknown[];
  /** Every other key of the record, untouched. */
  readonly other: Readonly<Record<string, unknown>>;
}

/**
 * Reads the known keys out of a record's JSON (as `fetchRecord` returns it): name,
 * description, artists, year, medium, dimensions, attributes, dependencies. A key that is
 * missing or of another type comes back null or empty; nothing throws.
 *
 * Every string is the creator's own text: escape it for display.
 *
 * Contract: the keys
 * [`Renderer`](https://github.com/6529-Collections/6529-stream/blob/83b9ac91545f678439ea8d25f875c5c0e4d6936e/src/content/Renderer.sol)
 * reads from a record for `tokenURI`.
 */
export function parseRecord(json: unknown): WorkRecord {
  const source: Record<string, unknown> = json !== null && typeof json === "object" && !Array.isArray(json) ? (json as Record<string, unknown>) : {};
  const text = (key: string) => (typeof source[key] === "string" ? source[key] : null);
  const known = new Set(["name", "description", "artists", "year", "medium", "dimensions", "attributes", "dependencies"]);
  const attributes = Array.isArray(source["attributes"]) ? source["attributes"] : [];
  return {
    name: text("name"),
    description: text("description"),
    artists: Array.isArray(source["artists"]) ? source["artists"].filter((entry): entry is string => typeof entry === "string") : [],
    year: typeof source["year"] === "number" && Number.isInteger(source["year"]) ? source["year"] : null,
    medium: text("medium"),
    dimensions: text("dimensions"),
    attributes: attributes.filter(
      (entry): entry is WorkRecord["attributes"][number] =>
        entry !== null &&
        typeof entry === "object" &&
        typeof (entry as { trait_type?: unknown }).trait_type === "string" &&
        ["string", "number"].includes(typeof (entry as { value?: unknown }).value)
    ),
    dependencies: Array.isArray(source["dependencies"]) ? source["dependencies"] : [],
    other: Object.fromEntries(Object.entries(source).filter(([key]) => !known.has(key))),
  };
}

/** The metadata a token contract serves to marketplaces and wallets. */
export interface TokenMetadata {
  /** The URI exactly as the contract answers it. */
  readonly uri: string;
  /** The JSON inside a `data:application/json` URI, parsed; null for any other URI or bad JSON. */
  readonly json: Readonly<Record<string, unknown>> | null;
  /**
   * Set when the renderer could not use the work's record: `not_open`, `incomplete` or
   * `invalid`. The name and description are then placeholders.
   */
  readonly recordStatus: string | null;
}

function parseDataUri(uri: string): Record<string, unknown> | null {
  const match = /^data:application\/json(;charset=[^;,]+)?(;utf8|;base64)?,/i.exec(uri);
  if (!match) return null;
  const body = uri.slice(match[0].length);
  try {
    // The renderer percent-escapes only `%` and `#`, the two bytes a non-base64 data URI cannot carry.
    const text = match[2]?.toLowerCase() === ";base64" ? new TextDecoder().decode(Uint8Array.from(atob(body), (c) => c.charCodeAt(0))) : body.replace(/%2[35]/g, (escaped) => (escaped === "%23" ? "#" : "%"));
    const parsed: unknown = JSON.parse(text);
    return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/**
 * The metadata of a work as marketplaces and wallets see it: `tokenURI(tokenId)`, with its
 * JSON parsed when it is a `data:` URI. Use it to compare what a page shows with what a
 * marketplace shows.
 *
 * It is the renderer's output: an `image` or `animation_url` inside it can point anywhere, so
 * treat it as untrusted and prefer `fetchWorkFile` for the art itself. Returns null when the
 * token does not exist or its renderer does not answer.
 *
 * Contract:
 * [`Stream6529.tokenURI`](https://github.com/6529-Collections/6529-stream/blob/83b9ac91545f678439ea8d25f875c5c0e4d6936e/src/core/StreamBase.sol),
 * answered by
 * [`Renderer.tokenURI`](https://github.com/6529-Collections/6529-stream/blob/83b9ac91545f678439ea8d25f875c5c0e4d6936e/src/content/Renderer.sol).
 */
export async function readTokenMetadata(client: Client, instance: StreamInstance, ref: WorkRef): Promise<TokenMetadata | null> {
  await assertInstanceChain(client, instance);
  // Unnamed on purpose. The token reverts for a token that does not exist, and passes on whatever
  // its renderer reverts with. A renderer is a replaceable contract with errors of its own, and
  // each of them means there is no metadata to show.
  const uri = await orOnRevert(
    readContract(client, { address: ref.token ?? instance.addresses.stream, abi: stream6529Abi, functionName: "tokenURI", args: [ref.tokenId] }),
    null
  );
  if (uri === null) return null;
  const json = parseDataUri(uri);
  return { uri, json, recordStatus: typeof json?.["record_status"] === "string" ? json["record_status"] : null };
}

/**
 * A token contract's own metadata (`contractURI`, ERC-7572), parsed like `readTokenMetadata`.
 * Works for the 1/1 contracts and the editions contracts.
 *
 * Contract:
 * [`Stream6529.contractURI`](https://github.com/6529-Collections/6529-stream/blob/83b9ac91545f678439ea8d25f875c5c0e4d6936e/src/core/StreamBase.sol).
 */
export async function readContractMetadata(client: Client, instance: StreamInstance, token?: Address): Promise<TokenMetadata | null> {
  await assertInstanceChain(client, instance);
  // Unnamed on purpose. The contracts of this release answer a stored string and do not revert.
  // A contract that reverts here has no `contractURI`, so it has no metadata of its own.
  const uri = await orOnRevert(readContract(client, { address: token ?? instance.addresses.stream, abi: stream6529Abi, functionName: "contractURI" }), null);
  if (uri === null) return null;
  return { uri, json: parseDataUri(uri), recordStatus: null };
}

/** An edition: the copies of one master work. */
export interface Edition {
  /** The editions contract and the edition's ID, which is its master's token ID. */
  readonly editions: Address;
  readonly editionId: bigint;
  /** False until a sale created the edition. */
  readonly exists: boolean;
  /** The sale contract that may mint it. */
  readonly minter: Address;
  /**
   * What the contract stores as `maxSupply`, which means two things. Before the edition is
   * sealed: the creator's cap, 0 for none. Once sealed: the final MAXIMUM, where 0 means no
   * copy can exist. It is a ceiling, not a count: sealing accepts any value from the copies
   * minted up to the cap, and the sale contract can still mint up to it. For display use the
   * three separate numbers `minted`, `sealedMaximum` and `cap`.
   */
  readonly maxSupply: number;
  /**
   * The final maximum number of copies, once the edition is sealed; null while it is not. No
   * more than this many copies can ever exist. It is NOT the number minted (`minted`), which
   * can be lower and can still rise to it.
   */
  readonly sealedMaximum: number | null;
  /**
   * The creator's original cap on copies, from the event that created the edition; 0 for no
   * cap, null if the event was not found in the range scanned.
   */
  readonly cap: number | null;
  /** Copies minted so far. */
  readonly minted: number;
  /**
   * True once the maximum is final (`sealedMaximum`) and can never rise. More copies can
   * still be minted while `minted` is below it.
   */
  readonly supplySealed: boolean;
  readonly royaltyReceiver: Address;
  /** Out of 100,000. */
  readonly royaltyRate: number;
  /**
   * True once the edition's royalty rate can never change again. The lock is the edition's
   * own: a lock on its master work's rate (`Work.royalty.locked`) does not set it.
   */
  readonly royaltyRateLocked: boolean;
  /** The edition's metadata URI, or null. */
  readonly uri: string | null;
  /** Copies `holder` owns, when a holder was given. */
  readonly balance: bigint | null;
}

/**
 * The edition of a master work on an editions contract: how many copies exist, whether more
 * can be minted, its royalty and whether the rate is locked, its metadata URI, and a holder's
 * balance.
 *
 * `editions` is the ERC-1155 contract (`readEditionVenue(...).editions`; default: the
 * instance's curated one).
 *
 * Contract: the `EditionCreated` event and [`StreamEditions6529.editionOf`, `uri`,
 * `balanceOf`](https://github.com/6529-Collections/6529-stream/blob/83b9ac91545f678439ea8d25f875c5c0e4d6936e/src/core/StreamEditions6529.sol).
 */
export async function readEdition(
  client: Client,
  instance: StreamInstance,
  args: { readonly editions?: Address; readonly editionId: bigint; readonly holder?: Address },
  options: LogScanOptions = {}
): Promise<Edition> {
  await assertInstanceChain(client, instance);
  const on = { address: args.editions ?? instance.addresses.streamEditions, abi: streamEditions6529Abi } as const;
  const [edition, created, uri, balance] = await Promise.all([
    readContract(client, { ...on, functionName: "editionOf", args: [args.editionId] }),
    scanEvents(client, instance, { address: on.address, event: EDITION_CREATED, args: { editionId: args.editionId } }, options),
    // Unnamed on purpose, as for `tokenURI`: the renderer's own errors pass through `uri`.
    orOnRevert(readContract(client, { ...on, functionName: "uri", args: [args.editionId] }), null),
    args.holder ? readContract(client, { ...on, functionName: "balanceOf", args: [args.holder, args.editionId] }) : null,
  ]);
  return {
    editions: on.address,
    editionId: args.editionId,
    exists: BigInt(edition.minter) !== 0n,
    minter: edition.minter,
    maxSupply: edition.maxSupply,
    sealedMaximum: edition.supplySealed ? edition.maxSupply : null,
    cap: created[0] ? created[0].args.maxSupply : null,
    minted: edition.minted,
    supplySealed: edition.supplySealed,
    royaltyReceiver: edition.royaltyReceiver,
    royaltyRate: edition.royaltyRate,
    royaltyRateLocked: edition.royaltyRateLocked,
    uri,
    balance,
  };
}

const WORK_MINTED = /*#__PURE__*/ getAbiItem({ abi: stream6529Abi, name: "WorkMinted" });
const EDITION_CREATED = /*#__PURE__*/ getAbiItem({ abi: streamEditions6529Abi, name: "EditionCreated" });

/** One work in a listing. */
export interface WorkListing {
  readonly token: Address;
  readonly tokenId: bigint;
  readonly collectionId: bigint;
  readonly artistId: bigint;
  /** The work's number within its collection, from 1. */
  readonly serial: number;
  readonly itemHash: Hex;
  readonly contentHash: Hex;
  /** `ITEM_KIND`: 0 an original, 1 an edition master. */
  readonly kind: number;
  /** The sale contract that minted it, and the block and transaction of the mint. */
  readonly minter: Address;
  readonly blockNumber: bigint;
  readonly transactionHash: Hex;
}

/**
 * The works of a token contract, oldest first, optionally only one collection's or one
 * creator's. Read from the contract's `WorkMinted` events, so it includes works that were
 * burned since; `readWork` tells what each is now.
 *
 * Without a `logSource`, each call scans the events from the instance's start block. A site
 * with its own indexer can use this read to check it.
 *
 * Contract: the `WorkMinted` event of
 * [`Stream6529`](https://github.com/6529-Collections/6529-stream/blob/83b9ac91545f678439ea8d25f875c5c0e4d6936e/src/core/StreamBase.sol)
 * (indexed by token, collection and creator).
 */
export async function readWorks(
  client: Client,
  instance: StreamInstance,
  filter: { readonly token?: Address; readonly collectionId?: bigint; readonly artistId?: bigint } = {},
  options: LogScanOptions = {}
): Promise<WorkListing[]> {
  await assertInstanceChain(client, instance);
  const token = filter.token ?? instance.addresses.stream;
  const args = {
    ...(filter.collectionId === undefined ? {} : { collectionId: filter.collectionId }),
    ...(filter.artistId === undefined ? {} : { artistId: filter.artistId }),
  };
  const logs = await scanEvents(client, instance, { address: token, event: WORK_MINTED, args }, options);
  return logs.map((log) => ({
    token,
    tokenId: log.args.tokenId,
    collectionId: log.args.collectionId,
    artistId: log.args.artistId,
    serial: log.args.serial,
    itemHash: log.args.facts.itemHash,
    contentHash: log.args.facts.contentHash,
    kind: log.args.facts.kind,
    minter: log.args.minter,
    blockNumber: log.blockNumber,
    transactionHash: log.transactionHash,
  }));
}

const STATEMENT_APPENDED = /*#__PURE__*/ getAbiItem({ abi: statementLogAbi, name: "StatementAppended" });

/** One entry of a subject's statement chain. */
export interface StatementEntry {
  /** Its position in the subject's chain, from 0. */
  readonly index: number;
  readonly entryHash: Hex;
  /** `STATEMENT_ROLE`: who spoke (creator, owner, curator, platform). */
  readonly role: number;
  readonly signer: Address;
  readonly kind: Hex;
  readonly schema: Hex;
  /** The hash of the statement's document and how it was computed (1 keccak256, 2 SHA-256, 3 BLAKE3). */
  readonly content: { readonly algorithm: number; readonly digest: Hex };
  /** Where the document is, as its author wrote it: untrusted text. */
  readonly uri: string;
  readonly fileId: Hex;
  readonly supersedes: Hex;
  /** Unix seconds. */
  readonly recordedAt: number;
  readonly transactionHash: Hex;
}

/** The statements made about a token or a package. */
export interface Statements {
  /** How many entries the log holds for the subject, and the head of its hash chain. */
  readonly count: number;
  readonly head: Hex;
  /** The entries found, oldest first. */
  readonly entries: readonly StatementEntry[];
  /** True when every entry the log counts was found and the newest one's head is the log's. */
  readonly complete: boolean;
  /** The entry hash of the latest dispute outcome about the subject, or null. */
  readonly latestDisputeOutcome: Hex | null;
}

/**
 * The statements the log holds about a subject: a token (`token`, `id`), or, with the zero
 * address as token, a package (`id` is the package root as a number).
 *
 * Statements are append-only attributions: who said what about a work, with a hash of the
 * document.
 *
 * The log reverts when it cannot read the item of a token it has to ask. That revert is
 * thrown: it is never read as "no dispute outcome".
 *
 * Contract: [`StatementLog.chainOf`,
 * `latestDisputeOutcome`](https://github.com/6529-Collections/6529-stream/blob/83b9ac91545f678439ea8d25f875c5c0e4d6936e/src/records/StatementLog.sol)
 * and its `StatementAppended` event.
 */
export async function readStatements(
  client: Client,
  instance: StreamInstance,
  subject: { readonly token: Address; readonly id: bigint },
  options: LogScanOptions = {}
): Promise<Statements> {
  await assertInstanceChain(client, instance);
  const log = { address: instance.addresses.statementLog, abi: statementLogAbi } as const;
  const [[count, head], outcome, appended] = await Promise.all([
    readContract(client, { ...log, functionName: "chainOf", args: [subject.token, subject.id] }),
    // The log answers zero for a subject with no outcome. It reverts only when it cannot read the
    // token's item, so that the failure never passes for "no outcome": it is thrown here too.
    readContract(client, { ...log, functionName: "latestDisputeOutcome", args: [subject.token, subject.id] }),
    scanEvents(client, instance, { address: log.address, event: STATEMENT_APPENDED, args: { subjectKey: statementSubjectKey(subject.token, subject.id) } }, options),
  ]);
  const entries = appended
    .filter((entry) => isAddressEqual(entry.args.statement.token, subject.token) && entry.args.statement.id === subject.id)
    .map((entry) => ({
      index: Number(entry.args.index),
      entryHash: entry.args.entryHash,
      role: entry.args.role,
      signer: entry.args.signer,
      kind: entry.args.statement.kind,
      schema: entry.args.statement.schema,
      content: entry.args.statement.content,
      uri: entry.args.statement.uri,
      fileId: entry.args.statement.fileId,
      supersedes: entry.args.statement.supersedes,
      recordedAt: Number(entry.args.recordedAt),
      transactionHash: entry.transactionHash,
    }));
  const newest = appended.at(-1);
  return {
    count: Number(count),
    head,
    entries,
    complete: entries.length === Number(count) && (newest === undefined || newest.args.head === head),
    latestDisputeOutcome: outcome && BigInt(outcome) !== 0n ? outcome : null,
  };
}
