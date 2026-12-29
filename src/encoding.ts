// SPDX-License-Identifier: Apache-2.0
import { decodeAbiParameters, decodeFunctionData, encodeAbiParameters, type Address, type Hex } from "viem";

import { englishAuctionAbi } from "./generated/abis/EnglishAuction.js";
import { saleStarterAbi } from "./generated/abis/SaleStarter.js";
import { MEDIA_FILES_ABI, PACKAGE_ITEM_ABI, type MediaFile, type PackageItem } from "./types.js";

/**
 * The byte encodings the contracts take as opaque `bytes`: start requests, edition `open`
 * data and deployment configurations. The tests compare each against bytes the Solidity code
 * produced and the real contracts accepted (`test/vectors/<instance>.json`), with one
 * exception. The vectors hold no configuration of an editions contract. The tests compare
 * `encodeIndependentEditionsConfig` with the constructor of that contract's ABI instead, and
 * the fork suite deploys an editions contract with its bytes.
 */

const STREAM_MINT_REQUEST = [
  {
    type: "tuple",
    components: [
      { name: "packageRoot", type: "bytes32" },
      { ...PACKAGE_ITEM_ABI, name: "item" },
      { name: "proof", type: "bytes32[]" },
      {
        name: "move",
        type: "tuple",
        components: [
          { name: "nonce", type: "uint256" },
          { name: "deadline", type: "uint64" },
          { name: "signature", type: "bytes" },
        ],
      },
    ],
  },
] as const;

const INDEPENDENT_MINT = [
  {
    type: "tuple",
    components: [
      { ...PACKAGE_ITEM_ABI, name: "item" },
      { ...MEDIA_FILES_ABI, name: "media" },
      { name: "consents", type: "bytes[]" },
    ],
  },
] as const;

/** What starts the sale of a curated 6529 Stream work. */
export interface StreamMintRequest {
  readonly packageRoot: Hex;
  readonly item: PackageItem;
  /** The item's Merkle proof in the package; empty for a package of one item. */
  readonly proof: readonly Hex[];
  readonly move: {
    readonly nonce: bigint;
    readonly deadline: bigint;
    /** `walletProof(wallet, signature)` of the lead creator's `MoveToStream` signature. */
    readonly signature: Hex;
  };
}

/**
 * `abi.encode(StreamMintRequest)`: the `request` of `EnglishAuction.start`, `startWithBid`
 * and `SaleStarter.start` for a curated work.
 *
 * Contract: decoded by [`PackageRegistry.authorize`](https://github.com/6529-Collections/6529-stream/blob/83b9ac91545f678439ea8d25f875c5c0e4d6936e/src/curation/PackageRegistry.sol).
 */
export function encodeStreamMintRequest(request: StreamMintRequest): Hex {
  return encodeAbiParameters(STREAM_MINT_REQUEST, [
    { packageRoot: request.packageRoot, item: request.item, proof: request.proof, move: request.move },
  ]);
}

/** What starts the sale of an Independent Stream work. */
export interface IndependentMint {
  readonly item: PackageItem;
  readonly media: readonly MediaFile[];
  /** One `walletProof` per collaborator, in party order after the lead creator; empty with none. */
  readonly consents: readonly Hex[];
}

/**
 * `abi.encode(IIndependentStream.IndependentMint)`: the `request` of `EnglishAuction.start`
 * and `startWithBid` for an Independent Stream work.
 *
 * Contract: decoded by [`IndependentStreamRegistry.authorize`](https://github.com/6529-Collections/6529-stream/blob/83b9ac91545f678439ea8d25f875c5c0e4d6936e/src/independent/IndependentStreamRegistry.sol).
 */
export function encodeIndependentMint(mint: IndependentMint): Hex {
  return encodeAbiParameters(INDEPENDENT_MINT, [{ item: mint.item, media: mint.media, consents: mint.consents }]);
}

/**
 * The `data` of `UniformEditionAuction.open` for a curated edition master:
 * `abi.encode(item, packageRoot, proof)`.
 *
 * Contract: [`UniformEditionAuction.open`](https://github.com/6529-Collections/6529-stream/blob/83b9ac91545f678439ea8d25f875c5c0e4d6936e/src/sales/UniformEditionAuction.sol).
 */
export function encodeCuratedEditionOpen(item: PackageItem, packageRoot: Hex, proof: readonly Hex[]): Hex {
  return encodeAbiParameters([PACKAGE_ITEM_ABI, { type: "bytes32" }, { type: "bytes32[]" }], [item, packageRoot, proof]);
}

/**
 * The `data` of `IndependentEditionAuction.open` for an Independent Stream edition master:
 * `abi.encode(item)`.
 *
 * Contract: [`IndependentEditionAuction.open`](https://github.com/6529-Collections/6529-stream/blob/83b9ac91545f678439ea8d25f875c5c0e4d6936e/src/independent/IndependentEditionAuction.sol).
 */
export function encodeIndependentEditionOpen(item: PackageItem): Hex {
  return encodeAbiParameters([PACKAGE_ITEM_ABI], [item]);
}

/** The constructor values of a creator's own 1/1 contract. */
export interface Independent721Config {
  /** The ERC-721 name, also the name of the contract's one collection. */
  readonly name: string;
  readonly symbol: string;
  /** `StreamWorkFacts6529` of the instance. */
  readonly workFacts: Address;
  /** `StreamDirectory6529` of the instance. */
  readonly streamDirectory: Address;
  /** The creator's ID: every work minted there names this creator. */
  readonly artistId: bigint;
  /** The first marketplace owner (ERC-173 `owner`): it edits the collection page on marketplaces, nothing else. */
  readonly owner: Address;
  /** The first renderer module, or the zero address for none. */
  readonly renderer: Address;
}

/**
 * The `config` of `IndependentStreamDeployer.deploy` for a 1/1 contract:
 * `abi.encode(name, symbol, workFacts, streamDirectory, artistId, owner, renderer)`.
 *
 * Contract: the constructor of [`IndependentStream6529`](https://github.com/6529-Collections/6529-stream/blob/83b9ac91545f678439ea8d25f875c5c0e4d6936e/src/independent/IndependentStream6529.sol).
 */
export function encodeIndependent721Config(config: Independent721Config): Hex {
  return encodeAbiParameters(
    [{ type: "string" }, { type: "string" }, { type: "address" }, { type: "address" }, { type: "uint256" }, { type: "address" }, { type: "address" }],
    [config.name, config.symbol, config.workFacts, config.streamDirectory, config.artistId, config.owner, config.renderer]
  );
}

/** The constructor values of the editions contract that partners a creator's 1/1 contract. */
export interface IndependentEditionsConfig {
  readonly name: string;
  readonly symbol: string;
  /** The creator's 1/1 contract. */
  readonly master: Address;
  readonly streamDirectory: Address;
  readonly artistId: bigint;
  readonly owner: Address;
}

/**
 * The `config` of `IndependentStreamDeployer.deploy` for an editions contract:
 * `abi.encode(name, symbol, master, streamDirectory, artistId, owner)`.
 *
 * Contract: the constructor of [`IndependentStreamEditions6529`](https://github.com/6529-Collections/6529-stream/blob/83b9ac91545f678439ea8d25f875c5c0e4d6936e/src/independent/IndependentStreamEditions6529.sol).
 */
export function encodeIndependentEditionsConfig(config: IndependentEditionsConfig): Hex {
  return encodeAbiParameters(
    [{ type: "string" }, { type: "string" }, { type: "address" }, { type: "address" }, { type: "uint256" }, { type: "address" }],
    [config.name, config.symbol, config.master, config.streamDirectory, config.artistId, config.owner]
  );
}

/**
 * Reads a curated start request back out of its bytes: the reverse of
 * `encodeStreamMintRequest`, with the move's nonce, deadline and signature. Returns null for
 * bytes that are not one.
 *
 * What comes back is whatever the bytes hold. Before use, check the item's hash against the
 * chain or the package (`itemHash`, `isPackageItem`).
 *
 * Contract: decoded the same way by [`PackageRegistry.authorize`](https://github.com/6529-Collections/6529-stream/blob/83b9ac91545f678439ea8d25f875c5c0e4d6936e/src/curation/PackageRegistry.sol).
 */
export function decodeStreamMintRequest(request: Hex): StreamMintRequest | null {
  try {
    const [mint] = decodeAbiParameters(STREAM_MINT_REQUEST, request);
    return { packageRoot: mint.packageRoot, item: mint.item, proof: mint.proof, move: { nonce: mint.move.nonce, deadline: mint.move.deadline, signature: mint.move.signature } };
  } catch {
    return null;
  }
}

/**
 * Reads an Independent Stream start request back out of its bytes: the reverse of
 * `encodeIndependentMint`. Returns null for bytes that are not one.
 *
 * What comes back is whatever the bytes hold. Before use, check the item's hash and that the
 * media list hashes to the item's `mediaHash` (`mediaMatchesItem`).
 *
 * Contract: decoded the same way by [`IndependentStreamRegistry.authorize`](https://github.com/6529-Collections/6529-stream/blob/83b9ac91545f678439ea8d25f875c5c0e4d6936e/src/independent/IndependentStreamRegistry.sol).
 */
export function decodeIndependentMint(request: Hex): IndependentMint | null {
  try {
    const [mint] = decodeAbiParameters(INDEPENDENT_MINT, request);
    return { item: mint.item, media: mint.media, consents: mint.consents };
  } catch {
    return null;
  }
}

/** How a work was minted, as the transaction that started its first sale carried it. */
export interface StartRequest {
  /** The token contract the sale was started for. */
  readonly token: Address;
  readonly item: PackageItem;
  /** The media list, where the call carried one (`SaleStarter.start`, or any Independent start). */
  readonly media: readonly MediaFile[] | null;
  /** Curated only: the package root and the item's proof. */
  readonly packageRoot: Hex | null;
  readonly proof: readonly Hex[] | null;
  /** Curated only: the lead creator's move as the request carried it (nonce, deadline, wallet proof). */
  readonly move: StreamMintRequest["move"] | null;
  /** Independent only: the collaborators' consents as the request carried them. */
  readonly consents: readonly Hex[] | null;
}

function decodeRequest(token: Address, request: Hex, media: readonly MediaFile[] | null): StartRequest | null {
  // The curated form is tried first, whatever the token: the two layouts do not decode as each other.
  const curated = decodeStreamMintRequest(request);
  if (curated) return { token, item: curated.item, media, packageRoot: curated.packageRoot, proof: curated.proof, move: curated.move, consents: null };
  const independent = decodeIndependentMint(request);
  if (independent) return { token, item: independent.item, media: independent.media, packageRoot: null, proof: null, move: null, consents: independent.consents };
  return null;
}

/**
 * Reads the item out of the calldata of a transaction that started a first sale:
 * `EnglishAuction.start`, `EnglishAuction.startWithBid` or `SaleStarter.start`. Returns null
 * for any other call.
 *
 * What comes back is whatever the caller sent. Check it before use:
 * `itemHash(result.item)` must equal `Stream6529.itemHashOf(tokenId)` (`readWorkItem` does).
 */
export function decodeStartCalldata(input: Hex): StartRequest | null {
  try {
    const call = decodeFunctionData({ abi: englishAuctionAbi, data: input });
    if (call.functionName === "start" || call.functionName === "startWithBid") {
      return decodeRequest(call.args[0], call.args[1], null);
    }
    return null;
  } catch {
    // Not an EnglishAuction call.
  }
  try {
    const call = decodeFunctionData({ abi: saleStarterAbi, data: input });
    return decodeRequest(call.args[1], call.args[2], call.args[3]);
  } catch {
    return null;
  }
}
