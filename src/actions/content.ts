// SPDX-License-Identifier: Apache-2.0
import { isAddressEqual, zeroAddress, type Client, type Hex } from "viem";
import { readContract } from "viem/actions";

import { contentStoreAbi } from "../generated/abis/ContentStore.js";
import { chunkData, type PreparedFile } from "../hashing/content.js";
import { assertInstanceChain, type StreamInstance } from "../instance.js";
import { orOnRevert } from "../reads/chain.js";
import { send, type StreamClients } from "./shared.js";

/**
 * Whether a file is registered in the content store.
 *
 * Contract: [`ContentStore.fileInfo`](https://github.com/6529-Collections/6529-stream/blob/034b31312eea83222b65489d0dad5913bedafb50/src/content/ContentStore.sol),
 * which reverts for an unknown file.
 */
export async function isFileRegistered(client: Client, instance: StreamInstance, fileId: Hex): Promise<boolean> {
  await assertInstanceChain(client, instance);
  const info = await orOnRevert(
    readContract(client, { address: instance.addresses.contentStore, abi: contentStoreAbi, functionName: "fileInfo", args: [fileId] }),
    null
  );
  return info !== null;
}

/**
 * Stores a file in the content store: writes each chunk that is not there yet, then registers
 * the manifest. Anyone may store any file, and a chunk or file stored already is skipped, so
 * the call can be repeated after a failure. With `upload: false` only the manifest is
 * registered: the file gets its ID, and its bytes are served from Arweave or IPFS.
 *
 * Every work needs its own primary bytes: a token contract mints a content hash once.
 *
 * Contract: [`ContentStore.writeChunk`, `registerManifest`](https://github.com/6529-Collections/6529-stream/blob/034b31312eea83222b65489d0dad5913bedafb50/src/content/ContentStore.sol).
 *
 * @returns the file ID (computed locally by `prepareFile`) and the transactions sent.
 */
export async function storeFile(
  clients: StreamClients,
  instance: StreamInstance,
  file: PreparedFile,
  options: { readonly upload?: boolean } = {}
): Promise<{ fileId: Hex; transactions: Hex[] }> {
  const store = { address: instance.addresses.contentStore, abi: contentStoreAbi } as const;
  const transactions: Hex[] = [];
  if (options.upload !== false) {
    for (const [index, chunk] of file.chunks.entries()) {
      const chunkHash = file.chunkHashes[index];
      if (chunkHash === undefined) throw new Error("a prepared file has one hash per chunk");
      const pointer = await readContract(clients.public, { ...store, functionName: "chunkPointer", args: [chunkHash] });
      if (!isAddressEqual(pointer, zeroAddress)) continue;
      const { hash } = await send(clients, instance, { ...store, functionName: "writeChunk", args: [chunkData(chunk)] });
      transactions.push(hash);
    }
  }
  if (!(await isFileRegistered(clients.public, instance, file.fileId))) {
    const { hash } = await send(clients, instance, {
      ...store,
      functionName: "registerManifest",
      args: [file.chunkHashes, file.length, file.encoding, file.mimeType, file.sha256],
    });
    transactions.push(hash);
  }
  return { fileId: file.fileId, transactions };
}
