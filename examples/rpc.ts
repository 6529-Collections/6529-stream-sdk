// SPDX-License-Identifier: Apache-2.0
/**
 * The RPC the examples and the live tests use.
 *
 * Most reads of a work scan events back to the instance's start block, so the provider must
 * keep that history and answer a log request of 40,000 blocks. The default is a list of two
 * keyless endpoints, tried in order. Neither is enough for an instance older than a few days.
 * On 15 December 2026 the first refused a log request over 1,400 blocks, and the second has
 * nodes that prune old logs and answer error 4444 ("pruned history unavailable") for part of
 * the requests.
 *
 * The order matters. A list of transports throws the last one's error, and the library repeats
 * a log request that failed with error 4444. With the pruning endpoint last, a request that one
 * of its nodes refuses is repeated. The first endpoint still serves the reads of current state.
 *
 * SEPOLIA_RPC_URL names your own instead: one URL, or several separated by commas.
 */
import { fallback, http, type Transport } from "viem";

export const SEPOLIA_RPC_URLS = ["https://sepolia.gateway.tenderly.co", "https://ethereum-sepolia-rpc.publicnode.com"] as const;

export function sepoliaTransport(): Transport {
  const named = (process.env["SEPOLIA_RPC_URL"] ?? "")
    .split(",")
    .map((url) => url.trim())
    .filter((url) => url.length > 0);
  const urls = named.length > 0 ? named : [...SEPOLIA_RPC_URLS];
  const [only] = urls;
  return urls.length === 1 && only !== undefined ? http(only) : fallback(urls.map((url) => http(url)));
}
