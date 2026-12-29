// SPDX-License-Identifier: Apache-2.0
import type { AbiParameterToPrimitiveType, Address, Hex } from "viem";

import { streamWorkFacts6529Abi } from "./generated/abis/StreamWorkFacts6529.js";

type OpenFunction = Extract<(typeof streamWorkFacts6529Abi)[number], { type: "function"; name: "open" }>;

function openInputs(): OpenFunction["inputs"] {
  const open = streamWorkFacts6529Abi.find(
    (entry): entry is OpenFunction => entry.type === "function" && entry.name === "open"
  );
  if (!open) throw new Error("StreamWorkFacts6529 ABI has no open function");
  return open.inputs;
}

/**
 * The ABI shape of `PackageItem` and of `MediaFile[]`, taken from the generated ABI of
 * `StreamWorkFacts6529.open(token, tokenId, item, media)`, so the encodings in this library
 * cannot drift from the contracts.
 */
export const PACKAGE_ITEM_ABI = openInputs()[2];
export const MEDIA_FILES_ABI = openInputs()[3];

/**
 * One item of an approved package: everything that is approved and that every party signs.
 * Source: [`PackageTypes.sol`](https://github.com/6529-Collections/6529-stream/blob/83b9ac91545f678439ea8d25f875c5c0e4d6936e/src/interfaces/types/PackageTypes.sol).
 */
export type PackageItem = AbiParameterToPrimitiveType<typeof PACKAGE_ITEM_ABI>;
/** One media file of a work: its content-store file ID, the SHA-256 of the decoded file, its role. */
export type MediaFile = AbiParameterToPrimitiveType<typeof MEDIA_FILES_ABI>[number];
/** A party of an item: an account and its role. */
export type Party = PackageItem["parties"][number];
/** A payee of an item's creator portion: by creator ID (account zero) or by fixed address (creator ID zero). */
export type Payee = PackageItem["payees"][number];
/** A license: an SPDX identifier and the file ID of its full text. */
export type License = PackageItem["license"];

/** A party's acceptance of a package root (`PartyAcceptance`). */
export interface PartyAcceptance {
  readonly account: Address;
  readonly profileId: Hex;
  readonly profileDocHash: Hex;
  /** Unix seconds, on the chain's clock. */
  readonly deadline: bigint;
}

/** A creator account's recorded fields (`ArtistIdentity`). */
export interface ArtistIdentity {
  readonly root: Address;
  readonly payout: Address;
  readonly profileId: Hex;
  readonly profileDocHash: Hex;
}
