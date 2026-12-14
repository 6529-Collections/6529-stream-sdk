// SPDX-License-Identifier: Apache-2.0
import { isAddressEqual, zeroAddress, type Hex } from "viem";
import { readContract, simulateContract } from "viem/actions";

import { FlowError, revertName } from "../errors.js";
import { contentStoreAbi } from "../generated/abis/ContentStore.js";
import { chunkData, manifestId, type PreparedFile } from "../hashing/content.js";
import { assertStorableChunks, assertStorableManifest } from "../hashing/storable.js";
import { type StreamInstance } from "../instance.js";
import { isContractRevert } from "../reads/chain.js";
import { isFileRegistered } from "../reads/creation.js";
import { assertReady, send, type StreamClients } from "./shared.js";
import { tracked, type Progress } from "./steps.js";

/**
 * Stores a file in the content store: writes each chunk that is not there yet, then registers
 * the manifest.
 *
 * Anyone can store any file, and a chunk or file stored already is skipped, so the call can be
 * repeated after a failure. With `upload: false` only the manifest is registered: the file
 * gets its ID, and its bytes are served from Arweave or IPFS.
 *
 * Every work needs its own primary bytes: a token contract mints a content hash once.
 *
 * The prepared file is checked against the store's rules before anything is sent, also with
 * `upload: false`. The rules are 1 to `MAX_CHUNKS` (4,096) chunks, a length that fits them, a
 * SHA-256, a MIME type the store takes, and a file ID that is the manifest's. With the upload,
 * every chunk but the last must hold exactly `CHUNK_SIZE` bytes, and every chunk must hash to
 * its chunk hash. `registerManifest` is simulated before the first chunk is written, so a
 * manifest the store refuses costs no chunk.
 *
 * `registerManifest` stores one word for each chunk hash, in one transaction. The contract's
 * interface registers a large manifest in pieces with `registerManifestList`, which this
 * library does not call.
 *
 * Contract: [`ContentStore.writeChunk`, `registerManifest`](https://github.com/6529-Collections/6529-stream/blob/75eb69772d29c743aee15b0f1cc39ea689613da1/src/content/ContentStore.sol).
 *
 * @returns the file ID (computed locally by `prepareFile`) and the transactions sent.
 * @throws FlowError `INVALID_INPUT` when the file breaks one of those rules, or the store's
 * simulation refuses the manifest.
 * @throws IncompleteActionError when a step fails after an earlier transaction was mined. It
 * carries the hashes mined so far, and `context` names the file and the chunk.
 */
export async function storeFile(
  clients: StreamClients,
  instance: StreamInstance,
  file: PreparedFile,
  options: { readonly upload?: boolean } = {}
): Promise<{ fileId: Hex; transactions: Hex[] }> {
  const upload = options.upload !== false;
  assertStorableManifest(file);
  if (manifestId(file) !== file.fileId.toLowerCase()) {
    throw new FlowError("INVALID_INPUT", `The prepared file names file ID ${file.fileId}, and its manifest hashes to ${manifestId(file)}.`);
  }
  if (upload) assertStorableChunks(file);
  const account = await assertReady(clients, instance);
  const store = { address: instance.addresses.contentStore, abi: contentStoreAbi } as const;
  const register = { ...store, functionName: "registerManifest", args: [file.chunkHashes, file.length, file.encoding, file.mimeType, file.sha256] } as const;
  const transactions: Hex[] = [];
  const progress: Progress = { action: "storeFile", transactions, step: null, context: { fileId: file.fileId, chunkIndex: null } };
  return tracked(progress, async () => {
    if (upload) {
      // The store judges a manifest only when it is registered. Ask it before a chunk is paid for.
      if (!(await isFileRegistered(clients.public, instance, file.fileId))) {
        try {
          await simulateContract(clients.public, { ...register, account });
        } catch (error) {
          // Unnamed on purpose: whatever the store reverts with, it refuses the manifest. The name is reported.
          if (!isContractRevert(error)) throw error;
          const name = revertName(error);
          throw new FlowError("INVALID_INPUT", `The content store refuses the manifest of file ${file.fileId}${name ? ` (${name})` : ""}. No chunk was written.`, { cause: error });
        }
      }
      for (const [index, chunk] of file.chunks.entries()) {
        const chunkHash = file.chunkHashes[index];
        if (chunkHash === undefined) throw new Error("a prepared file has one hash per chunk");
        progress.context = { fileId: file.fileId, chunkIndex: index };
        const pointer = await readContract(clients.public, { ...store, functionName: "chunkPointer", args: [chunkHash] });
        if (!isAddressEqual(pointer, zeroAddress)) continue;
        progress.step = "writeChunk";
        const { hash } = await send(clients, instance, { ...store, functionName: "writeChunk", args: [chunkData(chunk)] });
        transactions.push(hash);
        progress.step = null;
      }
    }
    progress.context = { fileId: file.fileId, chunkIndex: null };
    if (!(await isFileRegistered(clients.public, instance, file.fileId))) {
      progress.step = "registerManifest";
      const { hash } = await send(clients, instance, register);
      transactions.push(hash);
    }
    return { fileId: file.fileId, transactions };
  });
}
