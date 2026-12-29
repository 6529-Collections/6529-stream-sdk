// SPDX-License-Identifier: Apache-2.0
import { encodeAbiParameters, getAddress, keccak256, toBytes, type Address, type Hex } from "viem";

import { FlowError } from "../errors.js";
import type { StreamProtocol } from "../instance.js";

/**
 * The ID of a token's sale, by the same rule on the English auction and on both edition auctions.
 *
 * On the English auction `token` is the 1/1 contract. On an edition auction `token` is the
 * editions contract and `tokenId` the edition ID, which equals its master's token ID.
 *
 * Rule: `uint256(keccak256(abi.encode(token, tokenId)))`.
 *
 * Contract:
 * [`EnglishAuction.saleIdOf`](https://github.com/6529-Collections/6529-stream/blob/83b9ac91545f678439ea8d25f875c5c0e4d6936e/src/sales/EnglishAuction.sol),
 * [`UniformEditionAuctionLens.saleIdOf`](https://github.com/6529-Collections/6529-stream/blob/83b9ac91545f678439ea8d25f875c5c0e4d6936e/src/sales/UniformEditionAuctionLens.sol).
 */
export function saleId(token: Address, tokenId: bigint): bigint {
  return BigInt(keccak256(encodeAbiParameters([{ type: "address" }, { type: "uint256" }], [token, tokenId])));
}

/**
 * The key of a statement subject: a token (`token`, `id`), or a work ID when `token` is zero.
 *
 * Rule: `keccak256(abi.encode(token, id))`.
 *
 * Contract:
 * [`StatementLog.subjectKey`](https://github.com/6529-Collections/6529-stream/blob/83b9ac91545f678439ea8d25f875c5c0e4d6936e/src/records/StatementLog.sol).
 */
export function statementSubjectKey(token: Address, id: bigint): Hex {
  return keccak256(encodeAbiParameters([{ type: "address" }, { type: "uint256" }], [token, id]));
}

/** What a creator consents to when listing an Independent Stream contract. */
export interface ListingTerms {
  /** The contract being listed. */
  readonly token: Address;
  /** `INDEPENDENT_FORM`: 0 for the 1/1 contract, 1 for its editions contract. */
  readonly form: number;
  /** For an editions contract, its 1/1 contract; otherwise the zero address. */
  readonly partner: Address;
  /** The network's share of sales and royalties, out of 100,000, as the contract reads it now. */
  readonly feeShare: number;
  /** Unix seconds, on the chain's clock. */
  readonly deadline: bigint;
}

/**
 * The subject of a listing consent: the `what` of the `Consent` message a creator signs to
 * list a contract. Compute it here and show its inputs to the creator; do not sign a value an
 * RPC supplied.
 *
 * It is not the `subject` field of that message. The `subject` of a listing consent is the
 * Independent Stream registry (`consentTypedData`).
 *
 * Rule: `keccak256(abi.encode(LISTING_DOMAIN, token, form, partner, feeShare, deadline))`.
 *
 * Contract:
 * [`IndependentStreamRegistry.listingSubject`](https://github.com/6529-Collections/6529-stream/blob/83b9ac91545f678439ea8d25f875c5c0e4d6936e/src/independent/IndependentStreamRegistry.sol).
 */
export function listingSubject(protocol: StreamProtocol, terms: ListingTerms): Hex {
  return keccak256(
    encodeAbiParameters(
      [{ type: "bytes32" }, { type: "address" }, { type: "uint8" }, { type: "address" }, { type: "uint32" }, { type: "uint64" }],
      [keccak256(toBytes(protocol.labels.independentListing)), terms.token, terms.form, terms.partner, terms.feeShare, terms.deadline]
    )
  );
}

/**
 * What a collaborator of an Independent Stream work consents to: the item and its royalty
 * rate. It is the `what` of the `Consent` message, whose `subject` is the token contract.
 *
 * Rule: `keccak256(abi.encode(tag, itemHash, royaltyRate))`. The tag is the instance's consent
 * label. On the earlier `sepolia-r9` instance it is the label itself, encoded as a string. On
 * later code it is the label's keccak256 (`INDEPENDENT_CONSENT_DOMAIN`), one word like the
 * other labels. `protocol` says which.
 *
 * Contract:
 * [`Core.independentConsent`](https://github.com/6529-Collections/6529-stream/blob/83b9ac91545f678439ea8d25f875c5c0e4d6936e/src/interfaces/core/CoreTypes.sol).
 */
export function independentConsent(protocol: StreamProtocol, itemHash: Hex, royaltyRate: number): Hex {
  const label = protocol.labels.independentConsent;
  return protocol.independentConsentTag === "bytes32"
    ? keccak256(encodeAbiParameters([{ type: "bytes32" }, { type: "bytes32" }, { type: "uint24" }], [keccak256(toBytes(label)), itemHash, royaltyRate]))
    : keccak256(encodeAbiParameters([{ type: "string" }, { type: "bytes32" }, { type: "uint24" }], [label, itemHash, royaltyRate]));
}

/**
 * The creator ID a wallet gets when its account is created: the address as a number.
 *
 * This is only the ID of a new account. A wallet that already belongs to an account has that
 * account's ID, which can be another wallet's number (a consolidated wallet, or a root that
 * was replaced). Read `Accounts.artistIdOf(wallet)` first; `readArtistId` does both.
 *
 * Contract: [`PackageTypes.sol`,
 * `Party`](https://github.com/6529-Collections/6529-stream/blob/83b9ac91545f678439ea8d25f875c5c0e4d6936e/src/interfaces/types/PackageTypes.sol).
 */
export function newArtistId(wallet: Address): bigint {
  return BigInt(wallet);
}

/** The address whose number a creator ID is. It is the account's first root, not always its current one. */
export function artistIdAddress(artistId: bigint): Address {
  if (artistId <= 0n || artistId >= 1n << 160n) {
    throw new FlowError("INVALID_INPUT", "An artist ID is a nonzero number of at most 160 bits.");
  }
  return getAddress(`0x${artistId.toString(16).padStart(40, "0")}`);
}
