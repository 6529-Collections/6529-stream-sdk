// SPDX-License-Identifier: Apache-2.0
import { hashTypedData, hexToBigInt, isAddressEqual, isHex, recoverAddress, size, slice, type Address, type Hex, type TypedDataDefinition } from "viem";

/** Half the order of secp256k1: an `s` above it is the "high" twin the contracts refuse. */
const HALF_ORDER = 0x7fffffffffffffffffffffffffffffff5d576e7357a4501ddfe92f46681b20a0n;
const LOW_255_BITS = (1n << 255n) - 1n;

/**
 * Why the contracts would refuse `signature` as the signature of a plain wallet (an EOA),
 * whoever signed it; null when its form is one they accept.
 *
 * The contracts accept two forms from a plain wallet, and no other:
 * - 65 bytes, `r || s || v`, with `v` exactly 27 or 28 and a low `s`;
 * - 64 bytes, the ERC-2098 compact form `r || yParityAndS`, with a low `s`.
 *
 * A `v` of 0 or 1 is refused, and so is the high-`s` twin of a valid signature. A contract
 * wallet (ERC-1271) is asked itself and may use any bytes up to 65,536; this check does not
 * apply to it. Because two forms of one signature are accepted, never use a signature's bytes
 * as an identifier.
 *
 * Contract: [`SignatureVerifier.isValidECDSA`](https://github.com/6529-Collections/6529-stream/blob/83b9ac91545f678439ea8d25f875c5c0e4d6936e/src/libraries/SignatureVerifier.sol);
 * nothing is read here.
 */
export function ecdsaSignatureProblem(signature: Hex): string | null {
  if (!isHex(signature, { strict: true })) return "The signature is not hex.";
  // An odd count of hex digits is not a whole number of bytes. Size rounds it up, so check
  // the count first: a 65-byte signature that lost its last digit has 129 digits, which
  // rounds up to 65. A 64-byte compact signature that lost one has 127 digits and would
  // otherwise pass as 64.
  if ((signature.length - 2) % 2 !== 0) return "The signature has an odd number of hex digits; a signature is a whole number of bytes.";
  const length = size(signature);
  if (length !== 64 && length !== 65) return `The signature is ${length} bytes; a wallet's signature is 65 bytes (or 64 in the compact form).`;
  const second = hexToBigInt(slice(signature, 32, 64));
  if (length === 65) {
    const v = Number(hexToBigInt(slice(signature, 64, 65)));
    if (v !== 27 && v !== 28) return `The signature's last byte (v) is ${v}; the contracts accept only 27 or 28.`;
    if (second > HALF_ORDER) return "The signature's s value is in the upper half; the contracts accept only the low form.";
    return null;
  }
  if ((second & LOW_255_BITS) > HALF_ORDER) return "The signature's s value is in the upper half; the contracts accept only the low form.";
  return null;
}

/** Whether `signature` has a form the contracts accept from a plain wallet (`ecdsaSignatureProblem` is null). */
export function isEcdsaSignature(signature: Hex): boolean {
  return ecdsaSignatureProblem(signature) === null;
}

/**
 * The plain wallet whose signature of `typedData` this is, or null when the signature's form
 * is not one the contracts accept or it recovers to nothing.
 *
 * For checking a signature that was stored or received before it is used: compare the answer
 * with the wallet expected.
 *
 * Contract: the same recovery as [`SignatureVerifier.isValidECDSA`](https://github.com/6529-Collections/6529-stream/blob/83b9ac91545f678439ea8d25f875c5c0e4d6936e/src/libraries/SignatureVerifier.sol);
 * nothing is read here.
 */
export async function recoverTypedDataSigner(typedData: TypedDataDefinition, signature: Hex): Promise<Address | null> {
  if (ecdsaSignatureProblem(signature) !== null) return null;
  try {
    const hash = hashTypedData(typedData);
    if (size(signature) === 65) return await recoverAddress({ hash, signature });
    const second = hexToBigInt(slice(signature, 32, 64));
    return await recoverAddress({ hash, signature: { r: slice(signature, 0, 32), s: `0x${(second & LOW_255_BITS).toString(16).padStart(64, "0")}`, yParity: Number(second >> 255n) } });
  } catch {
    return null;
  }
}

/**
 * Whether `signature` is the plain wallet `signer`'s signature of `typedData`, in a form the
 * contracts accept. False for a contract wallet's signature, which only the chain can check
 * (the contracts ask the wallet itself, ERC-1271).
 *
 * Contract: [`SignatureVerifier.isValidECDSA`](https://github.com/6529-Collections/6529-stream/blob/83b9ac91545f678439ea8d25f875c5c0e4d6936e/src/libraries/SignatureVerifier.sol);
 * nothing is read here.
 */
export async function isSignedBy(typedData: TypedDataDefinition, signature: Hex, signer: Address): Promise<boolean> {
  const recovered = await recoverTypedDataSigner(typedData, signature);
  return recovered !== null && isAddressEqual(recovered, signer);
}
