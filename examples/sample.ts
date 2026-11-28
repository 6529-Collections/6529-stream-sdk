// SPDX-License-Identifier: Apache-2.0
/**
 * The work the examples and the live tests read when none is named: one constant, so that a
 * better sample is a change of one line. (The README's first example names the same token.)
 *
 * Token 2 of the curated Stream contract on Sepolia r10 is "Tidal Lines": an edition master
 * whose art (an SVG of about 10 kB) is stored on chain. Its 1/1 sold for 0.05 ETH, its
 * edition sale is over (one copy minted, sealed at a maximum of one, of a cap of five), and
 * the artist has taken 0.0375 ETH out of the seller vault. The live tests check these facts.
 */
export const SAMPLE_TOKEN_ID = 2n;
