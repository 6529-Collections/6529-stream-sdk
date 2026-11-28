import { encodeAbiParameters, keccak256, toBytes, type Hex } from "viem";

import { MEDIA_DOMAIN, PACKAGE_ITEM_DOMAIN } from "../constants.js";
import { MEDIA_FILES_ABI, PACKAGE_ITEM_ABI, type MediaFile, type PackageItem } from "../types.js";

/**
 * An item's hash: its identity, consumed at most once.
 *
 * Rule: `keccak256(abi.encode(PACKAGE_ITEM_DOMAIN, item))`. No chain ID and no contract
 * address enter it, so an item has the same hash on every chain.
 *
 * Contract: [`WorksHashing.itemHash`](https://github.com/6529-Collections/6529-works/blob/main/src/interfaces/types/WorksHashing.sol),
 * read back from a minted work with `Stream6529.itemHashOf(tokenId)`.
 */
export function itemHash(item: PackageItem): Hex {
  return keccak256(encodeAbiParameters([{ type: "bytes32" }, PACKAGE_ITEM_ABI], [PACKAGE_ITEM_DOMAIN, item]));
}

/**
 * The hash of an ordered media list, which `PackageItem.mediaHash` commits to. The primary
 * file comes first and carries the item's `contentHash`.
 *
 * Rule: `keccak256(abi.encode(MEDIA_DOMAIN, media))`.
 *
 * Contract: [`WorksHashing.mediaHash`](https://github.com/6529-Collections/6529-works/blob/main/src/interfaces/types/WorksHashing.sol).
 */
export function mediaHash(media: readonly MediaFile[]): Hex {
  return keccak256(encodeAbiParameters([{ type: "bytes32" }, MEDIA_FILES_ABI], [MEDIA_DOMAIN, media]));
}

/**
 * A license's canonical key: keccak256 of its SPDX identifier with the ASCII letters A to Z
 * lowercased. Only those 26 bytes change, exactly as the contract does it, so this is not
 * `toLowerCase()`.
 *
 * Contract: [`WorksHashing.licenseKey`](https://github.com/6529-Collections/6529-works/blob/main/src/interfaces/types/WorksHashing.sol).
 */
export function licenseKey(spdxId: string): Hex {
  const bytes = toBytes(spdxId);
  for (let i = 0; i < bytes.length; i++) {
    const byte = bytes[i] ?? 0;
    if (byte >= 0x41 && byte <= 0x5a) bytes[i] = byte + 32;
  }
  return keccak256(bytes);
}
