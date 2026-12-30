// SPDX-License-Identifier: Apache-2.0
import { decodeAbiParameters, encodeAbiParameters, keccak256, size, stringToBytes, type Hex } from "viem";

import { DENOMINATOR } from "./constants.js";
import { FlowError } from "./errors.js";
import type { StreamInstance } from "./instance.js";
import type { PackageItem, Payee } from "./types.js";

/** The first ABI word of signed primary sale terms. Legacy adapter params have no such tag. */
export const PRIMARY_TERMS_TAG = keccak256(stringToBytes("6529STREAM_PRIMARY_TERMS_V1"));

/**
 * Refuse submission of a tagged item when the generated instance lacks V1 primary terms support.
 * Call this before a signing, approval or sale action. Hashing and decoding remain available for any item.
 *
 * Contract: no call; checks the instance capability generated from its deployment source.
 */
export function assertPrimaryTermsSupported(instance: StreamInstance, item: Pick<PackageItem, "sale">): void {
  const params = item.sale.params;
  if (size(params) >= 32 && params.slice(0, 66).toLowerCase() === PRIMARY_TERMS_TAG.toLowerCase() && instance.capabilities?.primarySaleTermsV1 !== true) {
    throw new FlowError("INVALID_INPUT", "This instance does not support signed primary network shares.");
  }
}

const TERMS_ABI = [{ type: "bytes32" }, { type: "uint32" }, { type: "bytes" }] as const;

export type PrimaryProduct = "curated" | "independent";

/**
 * The minimum network share of a primary sale, out of 100,000.
 *
 * Contract: the signed primary terms policy; on-chain enforcement depends on a matching deployment.
 */
export function minimumPrimaryNetworkShare(product: PrimaryProduct): number {
  if (product === "curated") return 25_000;
  if (product === "independent") return 10_000;
  throw new FlowError("INVALID_INPUT", "The primary product must be curated or independent.");
}

function assertShare(share: number, product: PrimaryProduct): void {
  if (!Number.isInteger(share) || share < minimumPrimaryNetworkShare(product) || share > DENOMINATOR) {
    throw new FlowError("INVALID_INPUT", `The ${product} primary network share must be an integer from ${minimumPrimaryNetworkShare(product)} to ${DENOMINATOR}.`);
  }
}

/**
 * Encode the creator's network share in the signed item's sale params, preserving the PackageItem ABI.
 *
 * Contract: the signed primary terms policy; on-chain enforcement depends on a matching deployment.
 */
export function encodePrimaryTerms(product: PrimaryProduct, primaryNetworkShare: number, adapterParams: Hex = "0x"): Hex {
  assertShare(primaryNetworkShare, product);
  return encodeAbiParameters(TERMS_ABI, [PRIMARY_TERMS_TAG, primaryNetworkShare, adapterParams]);
}

export type DecodedPrimaryTerms =
  | { readonly kind: "legacy"; readonly adapterParams: Hex }
  | { readonly kind: "signed"; readonly primaryNetworkShare: number; readonly adapterParams: Hex };

/**
 * Read tagged primary terms; untagged bytes remain legacy adapter params. A tagged payload must be canonical.
 *
 * Contract: the signed primary terms policy; on-chain enforcement depends on a matching deployment.
 */
export function decodePrimaryTerms(params: Hex, product: PrimaryProduct): DecodedPrimaryTerms {
  if (size(params) < 32 || params.slice(0, 66).toLowerCase() !== PRIMARY_TERMS_TAG.toLowerCase()) {
    return { kind: "legacy", adapterParams: params };
  }
  let share: number;
  let adapterParams: Hex;
  try {
    const [tag, decodedShare, decodedParams] = decodeAbiParameters(TERMS_ABI, params);
    if (tag.toLowerCase() !== PRIMARY_TERMS_TAG.toLowerCase()) throw new Error("Wrong primary terms tag");
    share = decodedShare;
    adapterParams = decodedParams;
    if (encodeAbiParameters(TERMS_ABI, [tag, decodedShare, decodedParams]).toLowerCase() !== params.toLowerCase()) {
      throw new Error("Noncanonical primary terms");
    }
  } catch {
    throw new FlowError("INVALID_INPUT", "Tagged primary terms must be a canonical ABI encoding without trailing bytes.");
  }
  assertShare(share, product);
  return { kind: "signed", primaryNetworkShare: share, adapterParams };
}

/**
 * Split an actual paid primary price, in its smallest currency unit. No price is assumed.
 *
 * Contract: primary sale settlement and `Splits` cumulative entitlements; matching deployment required.
 */
export function previewPrimaryProceeds(pricePaid: bigint, primaryNetworkShare: number, payees: readonly Payee[], creatorVaultObservedBefore = 0n): {
  readonly pricePaid: bigint;
  readonly creatorAmount: bigint;
  readonly networkAmount: bigint;
  readonly creatorPayees: readonly { readonly payee: Payee; readonly amount: bigint }[];
  readonly creatorVaultDustChange: bigint;
} {
  if (pricePaid < 0n || creatorVaultObservedBefore < 0n || !Number.isInteger(primaryNetworkShare) || primaryNetworkShare < 0 || primaryNetworkShare > DENOMINATOR) {
    throw new FlowError("INVALID_INPUT", "The paid price must be nonnegative and the network share must be from 0 to 100,000.");
  }
  if (payees.length === 0 || payees.some((payee) => !Number.isInteger(payee.share) || payee.share <= 0) || payees.reduce((sum, payee) => sum + payee.share, 0) !== DENOMINATOR) {
    throw new FlowError("INVALID_INPUT", "Creator payee shares must be positive and add to 100,000.");
  }
  const creatorAmount = (pricePaid * BigInt(DENOMINATOR - primaryNetworkShare)) / BigInt(DENOMINATOR);
  const networkAmount = pricePaid - creatorAmount;
  let entitled = 0n;
  const creatorPayees = payees.map((payee) => {
    const share = BigInt(payee.share);
    const amount = ((creatorVaultObservedBefore + creatorAmount) * share) / BigInt(DENOMINATOR) - (creatorVaultObservedBefore * share) / BigInt(DENOMINATOR);
    entitled += amount;
    return { payee, amount };
  });
  return { pricePaid, creatorAmount, networkAmount, creatorPayees, creatorVaultDustChange: creatorAmount - entitled };
}
