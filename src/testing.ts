// SPDX-License-Identifier: Apache-2.0
/**
 * Helpers for tests and test instances only. They are kept out of the main entry so that
 * nothing here ends up in a real flow by accident.
 */
import { encodeAbiParameters, keccak256, type Address, type Hex } from "viem";

export { send, sign, accountOf, assertReady } from "./actions/shared.js";
export { allowClockDifferenceForTests } from "./reads/chain.js";

/**
 * Placeholder profile fields for a test account: the values the contracts repository's test
 * flows use. FOR TEST INSTANCES ONLY. A real account's `profileId` is its 6529 profile ID and
 * `profileDocHash` the hash of its profile document, and the first acceptance or listing
 * stores them on the new account.
 */
export function testProfile(account: Address): { profileId: Hex; profileDocHash: Hex } {
  const hash = (label: string) => keccak256(encodeAbiParameters([{ type: "string" }, { type: "address" }], [label, account]));
  return { profileId: hash("6529 profile"), profileDocHash: hash("6529 profile document") };
}
