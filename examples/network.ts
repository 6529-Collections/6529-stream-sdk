// SPDX-License-Identifier: Apache-2.0
/**
 * How the Sepolia r10 instance is governed right now, read from the chain. Read-only.
 *
 *   npm run example:network
 *   SEPOLIA_RPC_URL=https://... npm run example:network
 */
import { createPublicClient, http } from "viem";
import { sepolia } from "viem/chains";

import { readNetwork, sepoliaR10 } from "../src/index.js";

const client = createPublicClient({
  chain: sepolia,
  transport: http(process.env["SEPOLIA_RPC_URL"] ?? "https://ethereum-sepolia-rpc.publicnode.com"),
  batch: { multicall: true },
});

const wait = (seconds: number) => (seconds === 0 ? "at once" : seconds % 86_400 === 0 ? `after ${seconds / 86_400} days` : `after ${seconds} seconds`);

async function main(): Promise<void> {
  const state = await readNetwork(client, sepoliaR10);
  console.log(`Instance ${sepoliaR10.name}: governed by ${state.network}${state.networkUnchanged ? "" : " (CHANGED since genesis)"}`);
  if (state.pendingNetwork) console.log(`  proposed successor: ${state.pendingNetwork}`);

  console.log("\nModules in force");
  for (const slot of state.modules) {
    console.log(`  ${slot.on}.${slot.slot}: ${slot.module ?? "(none)"}`);
    if (slot.pending) console.log(`    waiting to replace it: ${slot.pending.module}, from ${new Date(slot.pending.readyAt * 1000).toISOString()}`);
  }
  for (const delay of state.moduleDelays) console.log(`  a new module on ${delay.on} takes effect ${wait(delay.seconds)}`);

  console.log("\nRoles");
  for (const role of state.roles) {
    const holders = role.holders.map((holder) => `${holder.label} ${holder.account}`).join("; ") || "nobody checked holds it";
    console.log(`  ${role.name} (${role.id}), calls run ${wait(role.executionDelay)}: ${holders}`);
  }

  console.log("\nGoverned functions");
  const changed = state.functions.filter((entry) => !entry.unchanged);
  console.log(`  ${state.functions.length} functions; ${changed.length} whose role differs from genesis`);
  for (const entry of changed) console.log(`    ${entry.contract}.${entry.signature}: genesis ${entry.role}, now role ${entry.roleIdNow}`);

  console.log("\nSettings");
  for (const setting of state.settings) {
    console.log(`  ${setting.contract}.${setting.getter} = ${setting.now ?? "?"}${setting.changed ? ` (genesis: ${setting.atGenesis})` : ""}`);
  }

  console.log("\nScheduled calls");
  if (state.scheduled.length === 0) console.log("  none");
  for (const operation of state.scheduled) {
    console.log(`  ${operation.what ?? operation.target} by ${operation.caller}: ${operation.ready ? "ready" : `from ${new Date(operation.executableAt * 1000).toISOString()}`}`);
  }

  console.log("\nSales");
  console.log(`  new 1/1 sales paused: ${state.paused.englishAuction}; new edition sales paused: ${state.paused.editionAuction}`);
  console.log(`  the auction may mint on Stream: ${state.minters.englishAuctionOnStream}; the edition auction on Editions: ${state.minters.editionAuctionOnEditions}`);
  for (const terms of state.economics) {
    console.log(`  ${terms.product}: network share ${terms.feeShare / 1000}%, royalty ${terms.royaltyRate / 1000}%, fees to ${terms.feeRecipient}`);
  }
  console.log(`  unsold curated works go to ${state.museum}`);
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
