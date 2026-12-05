// SPDX-License-Identifier: Apache-2.0
/**
 * The work the examples and the live tests read when none is named: one constant, so that a
 * better sample is a change of one line. (The README's first example names the same token.)
 *
 * Token 2 of the curated Stream contract on Sepolia r10 is "Tidal Lines": an edition master
 * whose art (an SVG of 10,229 bytes) is stored on chain. Its 1/1 sold for 0.05 ETH, of which
 * 0.0375 ETH were the seller's proceeds. Its edition sale is settled: one copy minted, a sealed
 * maximum of one, a cap of five. The artist has taken at least 0.0375 ETH out of the seller
 * vault. The live tests check these facts.
 */
export const SAMPLE_TOKEN_ID = 2n;
