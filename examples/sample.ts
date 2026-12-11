// SPDX-License-Identifier: Apache-2.0
/**
 * The work the examples and the live tests read when none is named: one constant, so that a
 * better sample is a change of one line. (The README's first example names the same token.)
 *
 * Token 1 of the curated Stream contract on Sepolia r12 is "Harbor Lights": a 1/1 with no
 * edition, whose art (an SVG of 4,425 bytes) is stored on chain. Its sale runs 24 hours and
 * took two bids in its first minutes, the higher one 0.0525 ETH. The sale ends on 11 December
 * 2026 at 19:00:36 UTC, or later if a late bid extends it. Until someone settles it the token
 * records no first sale, and after that a sale to the top bidder. The live tests check these
 * facts.
 */
export const SAMPLE_TOKEN_ID = 1n;
