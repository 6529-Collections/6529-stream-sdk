// SPDX-License-Identifier: Apache-2.0
import { encodeAbiParameters, keccak256, stringToBytes, toBytes, type Hex } from "viem";

import type { StreamProtocol } from "../instance.js";
import { MEDIA_FILES_ABI, PACKAGE_ITEM_ABI, type MediaFile, type PackageItem } from "../types.js";

/**
 * An item's hash: its identity, consumed at most once.
 *
 * Rule: `keccak256(abi.encode(PACKAGE_ITEM_DOMAIN, item))`. No chain ID and no contract
 * address enter it, so an item has the same hash on every chain.
 *
 * Contract: [`StreamHashing.itemHash`](https://github.com/6529-Collections/6529-stream/blob/75eb69772d29c743aee15b0f1cc39ea689613da1/src/interfaces/types/StreamHashing.sol),
 * read back from a minted work with `Stream6529.itemHashOf(tokenId)`.
 */
export function itemHash(protocol: StreamProtocol, item: PackageItem): Hex {
  const domain = keccak256(toBytes(protocol.labels.packageItem));
  return keccak256(encodeAbiParameters([{ type: "bytes32" }, PACKAGE_ITEM_ABI], [domain, item]));
}

/**
 * The hash of an ordered media list, which `PackageItem.mediaHash` commits to. The primary
 * file comes first and carries the item's `contentHash`.
 *
 * Rule: `keccak256(abi.encode(MEDIA_DOMAIN, media))`.
 *
 * Contract: [`StreamHashing.mediaHash`](https://github.com/6529-Collections/6529-stream/blob/75eb69772d29c743aee15b0f1cc39ea689613da1/src/interfaces/types/StreamHashing.sol).
 */
export function mediaHash(protocol: StreamProtocol, media: readonly MediaFile[]): Hex {
  const domain = keccak256(toBytes(protocol.labels.media));
  return keccak256(encodeAbiParameters([{ type: "bytes32" }, MEDIA_FILES_ABI], [domain, media]));
}

/**
 * A license's canonical key: keccak256 of its SPDX identifier with the ASCII letters A to Z
 * lowercased. Only those 26 bytes change, exactly as the contract does it, so this is not
 * `toLowerCase()`. The identifier is always hashed as UTF-8 text: `0xABCD` is the six
 * characters, never the two bytes they spell in hexadecimal.
 *
 * Contract: [`StreamHashing.licenseKey`](https://github.com/6529-Collections/6529-stream/blob/75eb69772d29c743aee15b0f1cc39ea689613da1/src/interfaces/types/StreamHashing.sol).
 */
export function licenseKey(spdxId: string): Hex {
  const bytes = stringToBytes(spdxId);
  for (let i = 0; i < bytes.length; i++) {
    const byte = bytes[i] ?? 0;
    if (byte >= 0x41 && byte <= 0x5a) bytes[i] = byte + 32;
  }
  return keccak256(bytes);
}

/**
 * Whether a media list is the one an item commits to: it hashes to the item's `mediaHash`.
 * For a media list that came from outside the chain (a file, a request someone sent).
 *
 * Contract: the same comparison as `StreamWorkFacts6529.open` makes with
 * [`StreamHashing.mediaHash`](https://github.com/6529-Collections/6529-stream/blob/75eb69772d29c743aee15b0f1cc39ea689613da1/src/interfaces/types/StreamHashing.sol);
 * nothing is read here.
 */
export function mediaMatchesItem(protocol: StreamProtocol, item: Pick<PackageItem, "mediaHash">, media: readonly MediaFile[]): boolean {
  return mediaHash(protocol, media) === item.mediaHash;
}
