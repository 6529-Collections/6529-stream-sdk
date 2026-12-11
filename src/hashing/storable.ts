// SPDX-License-Identifier: Apache-2.0
import { keccak256 } from "viem";

import { CHUNK_SIZE, MAX_CHUNKS, MAX_MIME_LENGTH } from "../constants.js";
import { FlowError } from "../errors.js";
import type { Manifest } from "./content.js";

/**
 * The content store's rules for a file, checked before anything is sent: the ones
 * `ContentStore._record` enforces when a manifest is registered, and the chunks a registered
 * file needs to ever be complete.
 */

/** The most bytes one stored file holds: `MAX_CHUNKS` chunks of `CHUNK_SIZE` bytes. */
const MAX_FILE_BYTES = MAX_CHUNKS * CHUNK_SIZE;

const number = (value: number | bigint): string => value.toLocaleString("en-US");

/** Refuses a byte length no manifest can state: zero, or more than `MAX_CHUNKS` full chunks. */
export function assertStorableLength(length: number): void {
  if (length === 0) throw new FlowError("INVALID_INPUT", "A stored file cannot be empty.");
  if (length > MAX_FILE_BYTES) {
    throw new FlowError(
      "INVALID_INPUT",
      `This file has ${number(length)} bytes. The content store takes at most ${number(MAX_FILE_BYTES)}: ${number(MAX_CHUNKS)} chunks of ${number(CHUNK_SIZE)} bytes.`
    );
  }
}

/** Refuses a MIME type the store's `_requireMime` refuses. */
export function assertStorableMimeType(mimeType: string): void {
  if (mimeType.length > MAX_MIME_LENGTH || !/^[a-z0-9+._-]+\/[a-z0-9+._-]+$/.test(mimeType)) {
    throw new FlowError("INVALID_INPUT", `"${mimeType}" is not a MIME type the content store takes: lower case type/subtype from a-z, 0-9 and "+", "-", ".", "_", at most ${MAX_MIME_LENGTH} characters.`);
  }
}

/** Refuses a manifest `registerManifest` reverts for: its chunk count, its length, its digest or its MIME type. */
export function assertStorableManifest(manifest: Pick<Manifest, "chunkHashes" | "length" | "mimeType" | "sha256">): void {
  const chunkCount = manifest.chunkHashes.length;
  if (chunkCount === 0 || chunkCount > MAX_CHUNKS) {
    throw new FlowError("INVALID_INPUT", `A stored file has 1 to ${number(MAX_CHUNKS)} chunks; this manifest lists ${number(chunkCount)} chunks.`);
  }
  const most = BigInt(chunkCount) * BigInt(CHUNK_SIZE);
  const least = most - BigInt(CHUNK_SIZE) + 1n;
  if (manifest.length < least || manifest.length > most) {
    throw new FlowError("INVALID_INPUT", `${number(chunkCount)} chunks hold ${number(least)} to ${number(most)} bytes; this manifest states a length of ${number(manifest.length)}.`);
  }
  if (!/^0x[0-9a-fA-F]{64}$/.test(manifest.sha256) || BigInt(manifest.sha256) === 0n) {
    throw new FlowError("INVALID_INPUT", `A manifest states the SHA-256 of the decoded file as 32 bytes that are not all zero; this one states ${manifest.sha256}.`);
  }
  assertStorableMimeType(manifest.mimeType);
}

/**
 * Refuses chunks the store cannot hold as this manifest's: every chunk but the last holds
 * exactly `CHUNK_SIZE` bytes, the last 1 to `CHUNK_SIZE`, and together they hold `length`
 * bytes. The store registers a manifest that breaks the layout, but the file is then never
 * complete.
 *
 * Each chunk must also be the bytes its chunk hash names. The store keeps a chunk under the
 * keccak256 of its own bytes, so a chunk of other bytes is written and paid for, and the
 * chunk the manifest lists stays missing.
 */
export function assertStorableChunks(file: Pick<Manifest, "chunkHashes" | "length"> & { readonly chunks: readonly Uint8Array[] }): void {
  if (file.chunks.length !== file.chunkHashes.length) {
    throw new FlowError("INVALID_INPUT", `A prepared file has one chunk for each chunk hash; this one has ${number(file.chunks.length)} chunks and ${number(file.chunkHashes.length)} hashes.`);
  }
  let total = 0n;
  file.chunks.forEach((chunk, index) => {
    const last = index === file.chunks.length - 1;
    if (last ? chunk.length === 0 || chunk.length > CHUNK_SIZE : chunk.length !== CHUNK_SIZE) {
      throw new FlowError(
        "INVALID_INPUT",
        `Chunk ${index} has ${number(chunk.length)} bytes. Every chunk but the last holds exactly ${number(CHUNK_SIZE)} bytes, and the last holds 1 to ${number(CHUNK_SIZE)}.`
      );
    }
    total += BigInt(chunk.length);
  });
  if (total !== file.length) {
    throw new FlowError("INVALID_INPUT", `The chunks hold ${number(total)} bytes together; the manifest states a length of ${number(file.length)}.`);
  }
  file.chunks.forEach((chunk, index) => {
    const listed = file.chunkHashes[index];
    if (keccak256(chunk) !== listed?.toLowerCase()) {
      throw new FlowError("INVALID_INPUT", `Chunk ${index} does not hash to ${listed}, the chunk hash the manifest lists for it.`);
    }
  });
}
