// SPDX-License-Identifier: Apache-2.0
import { FILE_ROLE, MAX_MEDIA_FILES } from "./constants.js";
import { FlowError } from "./errors.js";
import { mediaHash } from "./hashing/items.js";
import type { StreamProtocol } from "./instance.js";
import type { MediaFile, PackageItem } from "./types.js";

/** Refuses a media list with no file or more than `MAX_MEDIA_FILES`: `StreamWorkFacts6529.open` reverts for it. */
export function assertMediaCount(media: readonly MediaFile[]): void {
  if (media.length === 0 || media.length > MAX_MEDIA_FILES) {
    throw new FlowError("INVALID_INPUT", `A work has 1 to ${MAX_MEDIA_FILES} media files; this list has ${media.length}.`);
  }
}

/**
 * Refuses a media list that no record can list for `item`: the checks that
 * `StreamWorkFacts6529.open` and an Independent Stream mint make on the list itself.
 *
 * `EnglishAuction.startWithBid` mints a curated item without its media list. A list that breaks
 * one of these rules then leaves a minted work whose record `open` refuses every time, so the
 * actions refuse it before the start.
 *
 * Whether each file is registered with the SHA-256 the list states needs the chain, and is not
 * checked here.
 */
export function assertMediaList(protocol: StreamProtocol, item: Pick<PackageItem, "contentHash" | "mediaHash">, media: readonly MediaFile[]): void {
  assertMediaCount(media);
  const [first, ...rest] = media;
  if (first?.role !== FILE_ROLE.PRIMARY || rest.some((file) => file.role === FILE_ROLE.PRIMARY)) {
    throw new FlowError("INVALID_INPUT", "A work has exactly one primary file, and it comes first.");
  }
  if (first.sha256Hash.toLowerCase() !== item.contentHash.toLowerCase()) {
    throw new FlowError("INVALID_INPUT", `The first file of the media list has SHA-256 ${first.sha256Hash}, and the item's contentHash is ${item.contentHash}: they must be equal.`);
  }
  // Hex in upper case is the same 32 bytes, and the contracts compare bytes.
  if (mediaHash(protocol, media) !== item.mediaHash.toLowerCase()) {
    throw new FlowError("INVALID_INPUT", "The media list does not hash to the item's mediaHash.");
  }
}
