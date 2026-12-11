// SPDX-License-Identifier: Apache-2.0
import { bytesToHex, encodeAbiParameters, keccak256, sha256, type Hex } from "viem";

import { CHUNK_SIZE, ENCODING } from "../constants.js";
import { FileVerificationError } from "../errors.js";
import { splitChunks, type Manifest } from "../hashing/content.js";

/** A manifest as the chain holds it. `digestKind` 0 means `sha256` is a SHA-256 of the decoded media. */
export interface ChainManifest extends Manifest {
  readonly digestKind: number;
}

/**
 * A manifest that contradicts itself: bytes that match every chunk hash it lists are not the
 * media whose SHA-256 it declares. The content store registers such a manifest, because it
 * does not recompute the declared SHA-256, and its file ID commits to both. No bytes can then
 * match the file ID, from any source.
 *
 * A caller of the library sees a `FileVerificationError`. `fetchFile` tells this one apart to
 * stop at once: another source cannot serve the file either.
 */
export class ManifestContradiction extends FileVerificationError {}

/** The file is larger than the limit of this call. Nothing is wrong with the file. */
class TooLarge extends FileVerificationError {}

/** The encodings `decodeStored` decodes. */
const DECODABLE: ReadonlySet<number> = new Set(Object.values(ENCODING));

/**
 * The file ID a manifest must have. For `digestKind` 0 this is `manifestId`; a file
 * registered with another digest kind appends the kind.
 *
 * Contract: [`ContentStore.registerManifest`, `registerManifestList`](https://github.com/6529-Collections/6529-stream/blob/75eb69772d29c743aee15b0f1cc39ea689613da1/src/content/ContentStore.sol).
 */
export function chainManifestId(manifest: ChainManifest): Hex {
  const types = [{ type: "bytes32[]" }, { type: "uint256" }, { type: "uint8" }, { type: "string" }, { type: "bytes32" }] as const;
  const values = [manifest.chunkHashes, manifest.length, manifest.encoding, manifest.mimeType, manifest.sha256] as const;
  if (manifest.digestKind === 0) return keccak256(encodeAbiParameters(types, values));
  return keccak256(encodeAbiParameters([...types, { type: "uint8" }], [...values, manifest.digestKind]));
}

function concatBytes(parts: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function decodeBase64(text: Uint8Array): Uint8Array {
  let ascii = "";
  for (const byte of text) ascii += String.fromCharCode(byte);
  // RFC 4648 section 4 only: the standard alphabet with padding and no line breaks.
  if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(ascii)) {
    throw new FileVerificationError("The stored bytes are not base64 text.");
  }
  const binary = atob(ascii);
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

async function gunzip(bytes: Uint8Array, maxBytes: number): Promise<Uint8Array> {
  const stream = new Blob([bytes as BlobPart]).stream().pipeThrough(new DecompressionStream("gzip"));
  const reader = stream.getReader();
  const parts: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > maxBytes) {
      await reader.cancel();
      throw new TooLarge(`The file is larger than ${maxBytes} bytes once unpacked.`);
    }
    parts.push(value);
  }
  return concatBytes(parts);
}

/** Turns stored bytes into the media: as they are, base64-decoded, unpacked from gzip, or both. */
export async function decodeStored(stored: Uint8Array, encoding: number, maxBytes: number): Promise<Uint8Array> {
  switch (encoding) {
    case ENCODING.IDENTITY:
      return stored;
    case ENCODING.GZIP:
      return gunzip(stored, maxBytes);
    case ENCODING.BASE64:
      return decodeBase64(stored);
    case ENCODING.GZIP_BASE64:
      return gunzip(decodeBase64(stored), maxBytes);
    default:
      throw new FileVerificationError(`Encoding ${encoding} is not one this release can decode.`);
  }
}

/**
 * Checks decoded media against the SHA-256 its manifest declares. Throws on a mismatch.
 * Only `digestKind` 0 (SHA-256) can be checked by this release.
 */
export function assertDecoded(manifest: ChainManifest, decoded: Uint8Array): void {
  if (manifest.digestKind !== 0) {
    throw new FileVerificationError(`Digest kind ${manifest.digestKind} is not one this release can check.`);
  }
  const actual = sha256(decoded);
  if (actual !== manifest.sha256.toLowerCase()) {
    throw new FileVerificationError(`SHA-256 is ${actual}, but the manifest declares ${manifest.sha256}.`);
  }
}

/** Refuses bytes that are not a manifest's stored form: its length, and every chunk's keccak256. */
function assertStoredForm(manifest: ChainManifest, stored: Uint8Array): void {
  if (BigInt(stored.length) !== manifest.length) {
    throw new FileVerificationError(`The stored length is ${stored.length} bytes, but the manifest declares ${manifest.length}.`);
  }
  const chunks = splitChunks(stored);
  if (chunks.length !== manifest.chunkHashes.length) {
    throw new FileVerificationError(`The bytes make ${chunks.length} chunks of ${CHUNK_SIZE}, but the manifest lists ${manifest.chunkHashes.length}.`);
  }
  chunks.forEach((chunk, index) => {
    const expected = manifest.chunkHashes[index];
    if (keccak256(chunk) !== expected?.toLowerCase()) {
      throw new FileVerificationError(`Chunk ${index} does not match its hash in the manifest.`);
    }
  });
}

/**
 * Checks stored bytes against a manifest, chunk by chunk, and returns the decoded media after
 * checking it against the manifest's SHA-256. Throws `FileVerificationError` on any mismatch.
 *
 * The stored length and every chunk's keccak256 must be the manifest's. The content store does
 * not recompute the SHA-256 a registrant declared, so the last check is the one that proves
 * the declaration honest.
 *
 * Bytes that pass the chunk checks are the file's stored form. If they do not decode in the
 * encoding the manifest declares, or decode to media with another SHA-256, the manifest
 * contradicts itself, and the error says so.
 */
export async function verifyStored(manifest: ChainManifest, stored: Uint8Array, maxBytes = 64 * 1024 * 1024): Promise<Uint8Array> {
  assertStoredForm(manifest, stored);
  // From here `stored` is proven: a failure below is the manifest's own, unless it is a limit
  // of this call or of this release.
  let decoded: Uint8Array;
  try {
    decoded = await decodeStored(stored, manifest.encoding, maxBytes);
  } catch (error) {
    if (error instanceof TooLarge || !DECODABLE.has(manifest.encoding)) throw error;
    throw new ManifestContradiction(
      `The stored bytes match every chunk hash of the manifest, and they do not decode in the encoding it declares (${manifest.encoding}): ${error instanceof Error ? error.message : String(error)}`
    );
  }
  if (manifest.digestKind !== 0) assertDecoded(manifest, decoded);
  const actual = sha256(decoded);
  if (actual !== manifest.sha256.toLowerCase()) {
    throw new ManifestContradiction(`The stored bytes match every chunk hash of the manifest, and their SHA-256 once decoded is ${actual}, but the manifest declares ${manifest.sha256}.`);
  }
  return decoded;
}

/**
 * Checks bytes fetched from outside the chain against a manifest: they may be the decoded
 * media (the usual case) or the stored form. Returns the decoded media, or throws.
 *
 * Decoded media is checked against the SHA-256 the manifest declares. For a file stored as it
 * is (`ENCODING.IDENTITY`) the media is also the stored form, so it must match the chunk
 * hashes too. The decoded media of a packed or base64 file can be checked against the SHA-256
 * alone: its stored form cannot be rebuilt from it.
 */
export async function verifyFetched(manifest: ChainManifest, bytes: Uint8Array, maxBytes = 64 * 1024 * 1024): Promise<Uint8Array> {
  if (manifest.digestKind === 0 && sha256(bytes) === manifest.sha256.toLowerCase()) {
    if (manifest.encoding === ENCODING.IDENTITY) {
      try {
        assertStoredForm(manifest, bytes);
      } catch (error) {
        // These bytes are the only ones with the declared SHA-256, and the chunk hashes are of others.
        throw new ManifestContradiction(
          `Bytes with the SHA-256 the manifest declares do not match its chunk hashes, in a file stored as it is: ${error instanceof Error ? error.message : String(error)}`
        );
      }
    }
    return bytes;
  }
  try {
    return await verifyStored(manifest, bytes, maxBytes);
  } catch (error) {
    // The stored form, proven chunk by chunk, shows a manifest that contradicts itself.
    if (error instanceof ManifestContradiction) throw error;
    throw new FileVerificationError(`The bytes (SHA-256 ${bytesToHex(sha256(bytes, "bytes"))}) are not the file the manifest declares.`);
  }
}

export { concatBytes };
