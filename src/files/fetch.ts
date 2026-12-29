// SPDX-License-Identifier: Apache-2.0
import { hexToBytes, type Client, type Hex } from "viem";
import { readContract } from "viem/actions";

import { CHUNK_SIZE, FILE_ROLE, LOCATOR_KIND, MAX_CHUNKS, MAX_RECORD_BYTES } from "../constants.js";
import { FileVerificationError, StreamSdkError } from "../errors.js";
import { contentStoreAbi } from "../generated/abis/ContentStore.js";
import { assertInstanceChain, type StreamInstance } from "../instance.js";
import { readWorkFiles, type WorkRef } from "../reads/work.js";
import { ManifestContradiction, chainManifestId, concatBytes, verifyFetched, verifyStored, type ChainManifest } from "./verify.js";

/** Where a verified file came from. */
export type FileSource = "onchain" | "arweave" | "ipfs";

/** A file whose bytes were checked against what the chain commits to. */
export interface VerifiedFile {
  readonly fileId: Hex;
  /** The decoded media. */
  readonly bytes: Uint8Array;
  readonly mimeType: string;
  /** SHA-256 of `bytes`, equal to the manifest's. */
  readonly sha256: Hex;
  /**
   * The manifest the bytes were checked against, itself proven against `fileId`: the chunk
   * hashes, the stored length, the encoding, the MIME type and the SHA-256.
   */
  readonly manifest: ChainManifest;
  readonly source: FileSource;
  /** The locator the bytes were fetched from, for an off-chain source. */
  readonly locator: string | null;
}

/** A registered copy of a file: `ar://<txid>` (kind 1) or `ipfs://<CIDv1>` (kind 2). */
export interface FileLocator {
  readonly kind: number;
  readonly uri: string;
}

export interface FetchFileOptions {
  /** Copies outside the chain, as `readWorkFiles` lists them. Without any, only the chain is tried. */
  readonly locators?: readonly FileLocator[];
  /** Which sources to try, in order. Default: the chain, then Arweave, then IPFS. */
  readonly sources?: readonly FileSource[];
  /** Gateways to fetch off-chain copies through, in order. Their answers are verified, so they need no trust. */
  readonly gateways?: { readonly arweave?: readonly string[]; readonly ipfs?: readonly string[] };
  /** The largest file accepted, stored or decoded, in bytes. Default: 64 MB. */
  readonly maxBytes?: number;
  /** How long one gateway request may take, in milliseconds. Default: 30 seconds. */
  readonly timeoutMs?: number;
  /** A `fetch` to use instead of the global one. */
  readonly fetch?: typeof fetch;
}

const DEFAULT_GATEWAYS = {
  arweave: ["https://arweave.net"],
  ipfs: ["https://ipfs.io", "https://dweb.link"],
} as const;

/** At most this many RPC calls run at once for one file, so a large file does not flood a public RPC. */
const RPC_CONCURRENCY = 8;

/** Runs `task` over `items`, at most `limit` at a time, keeping the order of the results. */
async function mapLimit<T, R>(items: readonly T[], limit: number, task: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    for (let index = next++; index < items.length; index = next++) {
      results[index] = await task(items[index] as T, index);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

/** The contracts accept exactly these two shapes: nothing may follow the content address. */
const ARWEAVE_URI = /^ar:\/\/([A-Za-z0-9_-]{43})$/;
const IPFS_URI = /^ipfs:\/\/(baf(?:krei|ybei)[a-z2-7]{52})$/;

/**
 * A file's manifest, read from the content store and proven against the file ID: the chunk
 * hashes, length, encoding, MIME type and SHA-256 must hash to `fileId`.
 *
 * No answer can pass for a manifest that is not this file ID's, so everything `fetchFile`
 * checks rests on the file ID. Whether that file ID belongs to a given work is another
 * question, answered by whoever supplied it (for a work: the token contract, through your
 * RPC).
 *
 * Contract: [`ContentStore.fileInfo`,
 * `chunkHash`](https://github.com/6529-Collections/6529-stream/blob/83b9ac91545f678439ea8d25f875c5c0e4d6936e/src/content/ContentStore.sol).
 */
export async function readManifest(client: Client, instance: StreamInstance, fileId: Hex): Promise<ChainManifest> {
  await assertInstanceChain(client, instance);
  const store = { address: instance.addresses.contentStore, abi: contentStoreAbi } as const;
  const info = await readContract(client, { ...store, functionName: "fileInfo", args: [fileId] });
  // Nothing is verified yet, so the chunk count is only an RPC's word: bound the work it can cause.
  if (info.chunkCount > BigInt(MAX_CHUNKS) || info.length > info.chunkCount * BigInt(CHUNK_SIZE)) {
    throw new StreamSdkError("MISMATCH", `The manifest the RPC answered for ${fileId} is not one the content store can hold.`);
  }
  const chunkHashes = await mapLimit(Array.from({ length: Number(info.chunkCount) }, (_, index) => index), RPC_CONCURRENCY, (index) =>
    readContract(client, { ...store, functionName: "chunkHash", args: [fileId, BigInt(index)] })
  );
  const manifest: ChainManifest = {
    chunkHashes,
    length: info.length,
    encoding: info.encoding,
    mimeType: info.mimeType,
    sha256: info.sha256Hash,
    digestKind: info.digestKind,
  };
  if (chainManifestId(manifest) !== fileId.toLowerCase()) {
    throw new StreamSdkError("MISMATCH", `The manifest the RPC answered for ${fileId} does not hash to that file ID.`);
  }
  return manifest;
}

async function fromChain(client: Client, instance: StreamInstance, fileId: Hex, manifest: ChainManifest, maxBytes: number): Promise<Uint8Array> {
  const store = { address: instance.addresses.contentStore, abi: contentStoreAbi } as const;
  if (!(await readContract(client, { ...store, functionName: "isComplete", args: [fileId] }))) {
    throw new FileVerificationError("the content store does not hold every chunk");
  }
  if (manifest.length > BigInt(maxBytes)) throw new FileVerificationError(`the file is larger than ${maxBytes} bytes`);
  const chunks = await mapLimit(manifest.chunkHashes, RPC_CONCURRENCY, (_, index) =>
    readContract(client, { ...store, functionName: "readChunk", args: [fileId, BigInt(index)] })
  );
  // A chunk is at most CHUNK_SIZE bytes: 2 + 2 hex characters per byte.
  if (chunks.some((chunk) => chunk.length > 2 + 2 * CHUNK_SIZE)) throw new FileVerificationError("a chunk is longer than the store allows");
  return verifyStored(manifest, concatBytes(chunks.map((chunk) => hexToBytes(chunk))), maxBytes);
}

async function download(url: string, options: FetchFileOptions, maxBytes: number): Promise<Uint8Array> {
  const response = await (options.fetch ?? fetch)(url, {
    redirect: "follow",
    signal: AbortSignal.timeout(options.timeoutMs ?? 30_000),
  });
  if (!response.ok) throw new FileVerificationError(`HTTP ${response.status}`);
  const declared = Number(response.headers.get("content-length") ?? 0);
  if (declared > maxBytes) throw new FileVerificationError(`the answer is larger than ${maxBytes} bytes`);
  const reader = response.body?.getReader();
  if (!reader) {
    const whole = new Uint8Array(await response.arrayBuffer());
    if (whole.length > maxBytes) throw new FileVerificationError(`the answer is larger than ${maxBytes} bytes`);
    return whole;
  }
  const parts: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > maxBytes) {
      await reader.cancel();
      throw new FileVerificationError(`the answer is larger than ${maxBytes} bytes`);
    }
    parts.push(value);
  }
  return concatBytes(parts);
}

function gatewayUrls(source: FileSource, locator: FileLocator, options: FetchFileOptions): string[] {
  const join = (gateway: string, path: string) => `${gateway.replace(/\/+$/, "")}/${path}`;
  if (source === "arweave" && locator.kind === LOCATOR_KIND.ARWEAVE) {
    const id = ARWEAVE_URI.exec(locator.uri)?.[1];
    return id ? (options.gateways?.arweave ?? DEFAULT_GATEWAYS.arweave).map((gateway) => join(gateway, id)) : [];
  }
  if (source === "ipfs" && locator.kind === LOCATOR_KIND.IPFS) {
    const cid = IPFS_URI.exec(locator.uri)?.[1];
    return cid ? (options.gateways?.ipfs ?? DEFAULT_GATEWAYS.ipfs).map((gateway) => join(gateway, `ipfs/${cid}`)) : [];
  }
  return [];
}

function reason(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Fetches a file and returns it only after its bytes were verified against its file ID.
 *
 * 1. The manifest is read from the content store and proven against `fileId` (`readManifest`).
 * 2. From the chain: every chunk must match its keccak256 in the manifest, and the decoded
 *    media its SHA-256.
 * 3. From Arweave or IPFS: the bytes a gateway answers must have the manifest's SHA-256 (or
 *    be the stored form, checked as in 2). A gateway that answers anything else is skipped.
 *
 * Sources are tried in order until one passes. If none does, a `FileVerificationError` lists
 * what was tried. Bytes that do not match the file ID are never returned. The default
 * gateways are public services: they see the IP address of whoever fetches.
 *
 * The content store does not recompute the SHA-256 a manifest declares, so a manifest can list
 * the chunks of one file and declare the SHA-256 of another. When a source shows that, no
 * bytes are returned and no further source is tried: bytes that match the chunk hashes do not
 * have the declared SHA-256, so nothing can match the file ID. A gateway's bytes for a file
 * stored as it is are checked against the chunk hashes as well as the SHA-256. The decoded
 * media of a packed or base64 file from a gateway is checked against the SHA-256 alone.
 *
 * Contract: [`ContentStore.readChunk`,
 * `isComplete`](https://github.com/6529-Collections/6529-stream/blob/83b9ac91545f678439ea8d25f875c5c0e4d6936e/src/content/ContentStore.sol);
 * locators from
 * [`WorkDelivery.locators`](https://github.com/6529-Collections/6529-stream/blob/83b9ac91545f678439ea8d25f875c5c0e4d6936e/src/stream/WorkDelivery.sol).
 */
export async function fetchFile(client: Client, instance: StreamInstance, fileId: Hex, options: FetchFileOptions = {}): Promise<VerifiedFile> {
  const manifest = await readManifest(client, instance, fileId);
  const maxBytes = options.maxBytes ?? 64 * 1024 * 1024;
  const attempts: string[] = [];
  const done = (bytes: Uint8Array, source: FileSource, locator: string | null): VerifiedFile => ({
    fileId,
    bytes,
    mimeType: manifest.mimeType,
    sha256: manifest.sha256,
    manifest,
    source,
    locator,
  });
  // A manifest that contradicts itself ends the fetch: no other source can serve its file.
  const failed = (from: string, error: unknown): void => {
    attempts.push(`${from}: ${reason(error)}`);
    if (error instanceof ManifestContradiction) {
      throw new FileVerificationError(`The manifest of file ${fileId} contradicts itself, so no bytes can be verified as this file.`, attempts);
    }
  };
  for (const source of options.sources ?? (["onchain", "arweave", "ipfs"] as const)) {
    if (source === "onchain") {
      try {
        return done(await fromChain(client, instance, fileId, manifest, maxBytes), "onchain", null);
      } catch (error) {
        failed("chain", error);
      }
      continue;
    }
    for (const locator of options.locators ?? []) {
      for (const url of gatewayUrls(source, locator, options)) {
        try {
          return done(await verifyFetched(manifest, await download(url, options, maxBytes), maxBytes), source, locator.uri);
        } catch (error) {
          failed(url, error);
        }
      }
    }
  }
  throw new FileVerificationError(`No source served file ${fileId} with the bytes its manifest declares.`, attempts);
}

/**
 * Fetches one file of a work, verified: the primary file by default, or the file with
 * `fileId`, which must be one of the work's files.
 *
 * The work's registered Arweave and IPFS copies are used when the chain does not hold the
 * file.
 *
 * Contract: as `readWorkFiles` and `fetchFile`.
 */
export async function fetchWorkFile(
  client: Client,
  instance: StreamInstance,
  ref: WorkRef,
  options: FetchFileOptions & { readonly fileId?: Hex } = {}
): Promise<VerifiedFile> {
  const files = await readWorkFiles(client, instance, ref);
  const file = options.fileId
    ? files.find((candidate) => candidate.fileId.toLowerCase() === options.fileId?.toLowerCase())
    : files.find((candidate) => candidate.role === FILE_ROLE.PRIMARY);
  if (!file) {
    throw new FileVerificationError(
      options.fileId ? `File ${options.fileId} is not one of this work's files.` : "The work's record is not open, so its files are not listed yet."
    );
  }
  return fetchFile(client, instance, file.fileId, { ...options, locators: options.locators ?? file.locators });
}

/**
 * A work's descriptive record (JSON: name, description, artists and more), fetched and
 * verified like any file, then parsed. The fields are whatever the creator wrote: treat them
 * as untrusted text.
 *
 * Contract: `factsOf(token, tokenId).recordFileId` in
 * [`StreamWorkFacts6529`](https://github.com/6529-Collections/6529-stream/blob/83b9ac91545f678439ea8d25f875c5c0e4d6936e/src/core/StreamWorkFacts6529.sol).
 */
export async function fetchRecord(client: Client, instance: StreamInstance, recordFileId: Hex, options: FetchFileOptions = {}): Promise<unknown> {
  // A record is at most `MAX_RECORD_BYTES`; a caller's larger limit for media does not apply.
  const file = await fetchFile(client, instance, recordFileId, { ...options, maxBytes: Math.min(options.maxBytes ?? MAX_RECORD_BYTES, MAX_RECORD_BYTES) });
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(file.bytes)) as unknown;
  } catch {
    throw new FileVerificationError(`Record ${recordFileId} is not JSON.`);
  }
}
