// SPDX-License-Identifier: Apache-2.0
/**
 * The RPC the examples and the live tests use.
 *
 * Most reads of a work scan events back to the instance's start block, so the provider must
 * keep that history. Some public endpoints have nodes that prune it and answer error 4444
 * ("pruned history unavailable") for part of the requests. The default is therefore a list,
 * tried in order: an endpoint that served the full history when this was written, then a
 * second one in case the first is down.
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
