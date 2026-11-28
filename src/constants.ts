import { keccak256, toBytes, zeroAddress, type Address, type Hex } from "viem";

/**
 * Constants of the 6529 Stream contracts. Each one is checked in the tests against the value
 * the Solidity code produces (`test/vectors/solidity.json`).
 *
 * Source: https://github.com/6529-Collections/6529-works/tree/main/src/interfaces/types
 */

/** `bytes32(0)`. */
export const ZERO_HASH: Hex = "0x0000000000000000000000000000000000000000000000000000000000000000";

/** Rates and shares are out of this (`Core.DENOMINATOR`): 100,000 is 100%. */
export const DENOMINATOR = 100_000;

/** `WorksHashing.PACKAGE_ITEM_DOMAIN`: the label every item hash starts with. */
export const PACKAGE_ITEM_DOMAIN = keccak256(toBytes("6529WORKS_PACKAGE_ITEM_V1"));
/** `WorksHashing.MEDIA_DOMAIN`: the label every media-list hash starts with. */
export const MEDIA_DOMAIN = keccak256(toBytes("6529WORKS_MEDIA_V1"));
/** `WorksHashing.CC0_LICENSE_KEY`: the key of CC0 1.0. */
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
/** `PartyRole` (`PackageTypes.sol`). The first party of every item is the lead ARTIST. */
export const PARTY_ROLE = { ARTIST: 0, COLLABORATOR: 1 } as const;
/** `SeedPolicy` (`PackageTypes.sol`). */
export const SEED_POLICY = { NONE: 0, ARTIST: 1, VRF: 2 } as const;
/** `FileRole` (`ContentTypes.sol`). Treat a role you do not know as AUXILIARY. */
export const FILE_ROLE = { PRIMARY: 0, PREVIEW: 1, AUXILIARY: 2 } as const;
/** `LocatorKind` (`ContentTypes.sol`). */
export const LOCATOR_KIND = { NONE: 0, ARWEAVE: 1, IPFS: 2, ONCHAIN: 3 } as const;
/** `IContentStore.Encoding`: how a file's stored bytes relate to the media. */
export const ENCODING = { IDENTITY: 0, GZIP: 1, BASE64: 2, GZIP_BASE64: 3 } as const;
/** `PrimaryOutcome` (`SaleTypes.sol`): how a 1/1's first sale ended. */
export const PRIMARY_OUTCOME = { NONE: 0, SOLD: 1, UNBID: 2, FROZEN_OUT: 3, RESCUED: 4 } as const;
/** `IEnglishAuction.AuctionState`. */
export const AUCTION_STATE = { NONE: 0, ACTIVE: 1, PAUSED: 2, ENDED: 3, SETTLED: 4, CANCELLED: 5 } as const;
/** `IUniformEditionAuction.AuctionStatus`. */
export const EDITION_STATUS = { NONE: 0, OPEN: 1, CLOSED: 2, SETTLING: 3, SETTLED: 4, VOID: 5 } as const;
/** The package status `PackageRegistry.packageOf` answers. */
export const PACKAGE_STATUS = { NONE: 0, APPROVED: 1, REVOKED: 2 } as const;
/** `IIndependentStreamRegistry.Form`. */
export const INDEPENDENT_FORM = { ERC721: 0, ERC1155: 1 } as const;
/** `IIndependentStreamRegistry.Status`. */
export const LISTING_STATUS = { NONE: 0, ACTIVE: 1, DELISTED: 2 } as const;
/** `WorkPowers`: the bits of the `powers` mask an artist can renounce. */
export const WORK_POWERS = { ROYALTY_RATE: 1, RELICENSE: 2, RENDERER_REPIN: 4, ALL: 7 } as const;
/** `IStatementLog.Role`. */
export const STATEMENT_ROLE = { NONE: 0, ARTIST: 1, OWNER: 2, CURATOR: 3, PLATFORM: 4 } as const;

/** `Slots.RENDERER`: the module slot of a token's renderer (the ASCII name, right-padded). */
export const SLOT_RENDERER: Hex = "0x52454e4445524552000000000000000000000000000000000000000000000000";

/** `ContentStore.CHUNK_SIZE`: the most bytes one stored chunk holds. */
export const CHUNK_SIZE = 24_575;
