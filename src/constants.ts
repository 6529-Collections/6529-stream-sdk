// SPDX-License-Identifier: Apache-2.0
import { keccak256, toBytes, zeroAddress, type Address, type Hex } from "viem";

/**
 * Constants of the 6529 Stream contracts.
 *
 * The tests compare these with values the Solidity code produced
 * (`test/vectors/<instance>.json`): `CC0_LICENSE_KEY`, `SALE_KIND`, `PRODUCT`, `CURRENCY_ETH`,
 * `CURRENCY_DEFAULT`, `SLOT_RENDERER` and `CHUNK_SIZE`. The vectors do not hold the size limits
 * at the end of the file, so `test/limits.test.ts` compares those with the numbers of the
 * Solidity source, typed by hand.
 *
 * No test compares the others with a value the Solidity code produced: `ZERO_HASH`,
 * `DENOMINATOR`, `CC0_SPDX_ID` and the numbered values (`ITEM_KIND`, `PARTY_ROLE`,
 * `SEED_POLICY`, `FILE_ROLE`, `LOCATOR_KIND`, `ENCODING`, `OUTCOME`, `AUCTION_STATE`,
 * `EDITION_STATUS`, `PACKAGE_STATUS`, `INDEPENDENT_FORM`, `LISTING_STATUS`, `WORK_POWERS`,
 * `STATEMENT_ROLE`). They were typed from the declarations of the Solidity source. Some are
 * inputs of hashes and encodings that the tests do compare with the vectors.
 *
 * Source: https://github.com/6529-Collections/6529-stream/tree/83b9ac91545f678439ea8d25f875c5c0e4d6936e/src/interfaces/types
 */

/** `bytes32(0)`. */
export const ZERO_HASH: Hex = "0x0000000000000000000000000000000000000000000000000000000000000000";

/** Rates and shares are out of this (`Core.DENOMINATOR`): 100,000 is 100%. */
export const DENOMINATOR = 100_000;

/** `StreamHashing.CC0_LICENSE_KEY`: the key of CC0 1.0. */
export const CC0_LICENSE_KEY = keccak256(toBytes("cc0-1.0"));
/** The SPDX identifier of CC0 1.0, in the case the contracts store it. */
export const CC0_SPDX_ID = "CC0-1.0";

/** `SaleKind`: the labels of the sale methods (`SaleTypes.sol`). */
export const SALE_KIND = {
  /** The English auction: how a 1/1 is first sold. */
  ENGLISH_AUCTION: keccak256(toBytes("ENGLISH_AUCTION")),
  /** The uniform-price edition auction. */
  UNIFORM_AUCTION: keccak256(toBytes("UNIFORM_AUCTION")),
} as const;

/** Product identifiers (`EconomicsTypes.sol`). */
export const PRODUCT = {
  STREAM: keccak256(toBytes("PRODUCT_STREAM")),
  EDITIONS: keccak256(toBytes("PRODUCT_EDITIONS")),
  INDEPENDENT: keccak256(toBytes("PRODUCT_INDEPENDENT")),
} as const;

/** The currency value meaning ETH (`CURRENCY_ETH`). */
export const CURRENCY_ETH: Address = zeroAddress;
/** The currency value meaning "the product's default", which is ETH (`CURRENCY_DEFAULT`). */
export const CURRENCY_DEFAULT: Address = "0xFFfFfFffFFfffFFfFFfFFFFFffFFFffffFfFFFfF";

/** `ItemKind` (`PackageTypes.sol`). An item's kind is an open `uint8`: later values may exist. */
export const ITEM_KIND = { ORIGINAL: 0, EDITION_MASTER: 1 } as const;
/** `PartyRole` (`PackageTypes.sol`). The first party of every item is the lead CREATOR. */
export const PARTY_ROLE = { ARTIST: 0, COLLABORATOR: 1 } as const;
/** `SeedPolicy` (`PackageTypes.sol`). */
export const SEED_POLICY = { NONE: 0, ARTIST: 1, VRF: 2 } as const;
/** `FileRole` (`ContentTypes.sol`). Treat a role you do not know as AUXILIARY. */
export const FILE_ROLE = { PRIMARY: 0, PREVIEW: 1, AUXILIARY: 2 } as const;
/** `LocatorKind` (`ContentTypes.sol`). */
export const LOCATOR_KIND = { NONE: 0, ARWEAVE: 1, IPFS: 2, ONCHAIN: 3 } as const;
/** `IContentStore.Encoding`: how a file's stored bytes relate to the media. */
export const ENCODING = { IDENTITY: 0, GZIP: 1, BASE64: 2, GZIP_BASE64: 3 } as const;
/** `Outcome` (`CoreTypes.sol`): how a 1/1's first sale ended, as the token records it in `workOf`. */
export const OUTCOME = { NONE: 0, SOLD: 1, UNSOLD: 2, RESCUED: 3 } as const;
/** `IEnglishAuction.AuctionState`. */
export const AUCTION_STATE = { NONE: 0, ACTIVE: 1, PAUSED: 2, ENDED: 3, SETTLED: 4, CANCELLED: 5 } as const;
/** `IUniformEditionAuction.AuctionStatus`. */
export const EDITION_STATUS = { NONE: 0, OPEN: 1, CLOSED: 2, SETTLING: 3, SETTLED: 4, VOID: 5 } as const;
/** The package status `PackageRegistry.packageOf` answers. */
export const PACKAGE_STATUS = { NONE: 0, APPROVED: 1, REVOKED: 2 } as const;
/** `IIndependentStreamRegistry.Form`. `PAIR` is not used by the contracts; it keeps the numbering. */
export const INDEPENDENT_FORM = { ERC721: 0, ERC1155: 1, PAIR: 2 } as const;
/** `IIndependentStreamRegistry.Status`. */
export const LISTING_STATUS = { NONE: 0, ACTIVE: 1, DELISTED: 2 } as const;
/** `WorkPowers`: the bits of the `powers` mask a creator can renounce. */
export const WORK_POWERS = { ROYALTY_RATE: 1, RELICENSE: 2, RENDERER_REPIN: 4, ALL: 7 } as const;
/** `IStatementLog.Role`. */
export const STATEMENT_ROLE = { NONE: 0, ARTIST: 1, OWNER: 2, CURATOR: 3, PLATFORM: 4 } as const;

/** `Slots.RENDERER`: the module slot of a token's renderer (the ASCII name, right-padded). */
export const SLOT_RENDERER: Hex = "0x52454e4445524552000000000000000000000000000000000000000000000000";

/** `ContentStore.CHUNK_SIZE`: the most bytes one stored chunk holds. */
export const CHUNK_SIZE = 24_575;
/** `ContentStore.MAX_CHUNKS`: the most chunks one file has, so a stored file holds at most 100,659,200 bytes. */
export const MAX_CHUNKS = 4_096;
/** `ContentStore.MAX_MIME_LENGTH`: the most bytes of a file's MIME type. */
export const MAX_MIME_LENGTH = 64;
/** `Splits.MAX_PAYEES`: the most payees one vault has, and so the most payees of one item. */
export const MAX_PAYEES = 64;

// The bounds of `Limits.sol`. A contract refuses an input above its bound, except
// `MAX_PREVIEW_BYTES`, which only the renderer applies. Both instances of this library hold
// the same values.

/**
 * `Limits.MAX_PARTIES`: the most parties (the lead creator and collaborators) of one item. An
 * item of the curated contract has no more payees than parties, so it is also the most payees
 * of such an item. An item of a creator's own contract has up to `MAX_PAYEES`.
 */
export const MAX_PARTIES = 16;
/** `Limits.MAX_MEDIA_FILES`: the most media files of one work, the primary file included. */
export const MAX_MEDIA_FILES = 32;
/** `Limits.MAX_LICENSE_ID_BYTES`: the most bytes of a license's SPDX identifier. */
export const MAX_LICENSE_ID_BYTES = 64;
/** `Limits.MAX_LOCATORS_PER_FILE`: the most locators one file of a work has. */
export const MAX_LOCATORS_PER_FILE = 16;
/** `Limits.MAX_URI_BYTES`: the most bytes of a locator URI the renderer prints. */
export const MAX_URI_BYTES = 2_048;
/** `Limits.MAX_RECORD_BYTES`: the most bytes of a descriptive record file. */
export const MAX_RECORD_BYTES = 12_288;
/** `Limits.MAX_ARTISTS`: the most creators a descriptive record lists. */
export const MAX_ARTISTS = 16;
/**
 * `Limits.MAX_PREVIEW_BYTES`: the most stored bytes of a preview file the renderer puts inside
 * the token's metadata, a file stored as it is counting eight times. No contract refuses a
 * larger preview; the renderer serves it by locator.
 */
export const MAX_PREVIEW_BYTES = 16_384;
/** `Limits.MAX_PROOF_DEPTH`: the most nodes of a Merkle proof (package items and allowlists). */
export const MAX_PROOF_DEPTH = 32;
