// SPDX-License-Identifier: Apache-2.0
/**
 * Everything a page about one work shows, from one call, printed as JSON. Read-only.
 *
 *   npm run example:work-page            # token 1 of the curated Stream contract on Sepolia r10
 *   npm run example:work-page -- 5
 *   SEPOLIA_RPC_URL=https://... npm run example:work-page
 */
import { createPublicClient, http } from "viem";
import { sepolia } from "viem/chains";

import { readWorkPage, sepoliaR10 } from "../src/index.js";
import { SAMPLE_TOKEN_ID } from "./sample.js";

const client = createPublicClient({
  chain: sepolia,
  transport: http(process.env["SEPOLIA_RPC_URL"] ?? "https://ethereum-sepolia-rpc.publicnode.com"),
  batch: { multicall: true },
});

async function main(): Promise<void> {
  const page = await readWorkPage(client, sepoliaR10, { tokenId: process.argv[2] ? BigInt(process.argv[2]) : SAMPLE_TOKEN_ID }, { fetchFiles: "all" });
  // Bytes are shown by length, and big numbers as text, so the page prints as JSON.
  const printable = (_key: string, value: unknown): unknown => {
    if (typeof value === "bigint") return value.toString();
    if (value instanceof Uint8Array) return `<${value.length} verified bytes>`;
    return value;
  };
  console.log(JSON.stringify(page, printable, 2));
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
