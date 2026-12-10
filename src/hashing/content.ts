// SPDX-License-Identifier: Apache-2.0
import { bytesToHex, encodeAbiParameters, keccak256, sha256, type Hex } from "viem";

import { CHUNK_SIZE, ENCODING } from "../constants.js";
import { FlowError } from "../errors.js";

/** What a content-store manifest states about a file. */
export interface Manifest {
  /** keccak256 of each stored chunk, in order. */
  readonly chunkHashes: readonly Hex[];
  /** The stored length in bytes. */
  readonly length: bigint;
  /** `ENCODING`: how the stored bytes relate to the media. */
  readonly encoding: number;
  readonly mimeType: string;
  /** SHA-256 of the decoded media. */
  readonly sha256: Hex;
}

/**
 * A file's ID in the content store.
 *
 * The ID commits to the chunk hashes, the stored length, the encoding, the MIME type and the
 * SHA-256 of the decoded media. A file fetched from anywhere can therefore be checked against
 * its ID alone.
 *
 * Rule: `keccak256(abi.encode(chunkHashes, length, encoding, mimeType, sha256Hash))`.
 *
 * Contract:
 * [`ContentStore.manifestId`](https://github.com/6529-Collections/6529-stream/blob/75eb69772d29c743aee15b0f1cc39ea689613da1/src/content/ContentStore.sol).
 */
export function manifestId(manifest: Manifest): Hex {
  return keccak256(
    encodeAbiParameters(
      [{ type: "bytes32[]" }, { type: "uint256" }, { type: "uint8" }, { type: "string" }, { type: "bytes32" }],
      [manifest.chunkHashes, manifest.length, manifest.encoding, manifest.mimeType, manifest.sha256]
    )
  );
}

/** Splits stored bytes into the chunks the content store takes: `CHUNK_SIZE` bytes each, the last one shorter. */
export function splitChunks(bytes: Uint8Array): Uint8Array[] {
  const chunks: Uint8Array[] = [];
  for (let offset = 0; offset < bytes.length; offset += CHUNK_SIZE) {
    chunks.push(bytes.subarray(offset, offset + CHUNK_SIZE));
  }
  return chunks;
}

/** `ContentStore.MAX_MIME_LENGTH`. */
const MAX_MIME_LENGTH = 64;

/** A file ready to store: its chunks, its manifest and the file ID it gets. */
export interface PreparedFile extends Manifest {
  /** The bytes as they are stored. */
  readonly bytes: Uint8Array;
  readonly chunks: readonly Uint8Array[];
  /** `manifestId` of this manifest: the file's ID before anything is sent. */
  readonly fileId: Hex;
}

/**
 * Prepares a file for the content store, stored as it is (identity encoding): chunks, chunk
 * hashes, SHA-256 and the file ID, all computed here.
 *
 * Contract: the arguments of
 * [`ContentStore.registerManifest`](https://github.com/6529-Collections/6529-stream/blob/75eb69772d29c743aee15b0f1cc39ea689613da1/src/content/ContentStore.sol).
 */
export function prepareFile(bytes: Uint8Array, mimeType: string): PreparedFile {
  if (bytes.length === 0) throw new FlowError("INVALID_INPUT", "A stored file cannot be empty.");
  // The store refuses any other MIME type, but only when the manifest is registered, after
  // every chunk has been paid for: check it first.
  if (mimeType.length > MAX_MIME_LENGTH || !/^[a-z0-9+._-]+\/[a-z0-9+._-]+$/.test(mimeType)) {
    throw new FlowError("INVALID_INPUT", `"${mimeType}" is not a MIME type the content store takes: lower case type/subtype from a-z, 0-9 and "+", "-", ".", "_", at most ${MAX_MIME_LENGTH} characters.`);
  }
  const chunks = splitChunks(bytes);
  const manifest: Manifest = {
    chunkHashes: chunks.map((chunk) => keccak256(chunk)),
    length: BigInt(bytes.length),
    encoding: ENCODING.IDENTITY,
    mimeType,
    sha256: sha256(bytes),
  };
  return { ...manifest, bytes, chunks, fileId: manifestId(manifest) };
}

/** Hex of bytes, for `ContentStore.writeChunk`. */
export function chunkData(chunk: Uint8Array): Hex {
  return bytesToHex(chunk);
}
