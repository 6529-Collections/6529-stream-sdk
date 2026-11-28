#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
/**
 * The instances this library is generated for, and one command to generate or check them all:
 *
 *   node scripts/instances.mjs --contracts ../6529-stream            # write src/generated/
 *   node scripts/instances.mjs --contracts ../6529-stream --check    # compare, write nothing
 *
 * Adding an instance (r10, say) is one entry here: its name, its deployment record, its flows
 * file (if it has a test gate), and the commit of the contracts repository to read them at.
 * Extra flags (`--committed-gate-abi`) are passed on to scripts/generate.mjs.
 */
import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const INSTANCES = [
  {
    name: "sepolia-r9",
    record: "deployments/11155111/core-1795840548.json",
    flows: "deployments/11155111/flows/r9.json",
    recordCommit: "034b31312eea83222b65489d0dad5913bedafb50",
  },
];

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const args = process.argv.slice(2);
  const at = args.indexOf("--contracts");
  if (at === -1 || !args[at + 1]) {
    console.error("instances: --contracts <checkout of the contracts repository> is required");
    process.exit(1);
  }
  const passed = args.filter((_, index) => index !== at && index !== at + 1);
  for (const instance of INSTANCES) {
    execFileSync(
      process.execPath,
      [
        join(dirname(fileURLToPath(import.meta.url)), "generate.mjs"),
        "--contracts", args[at + 1],
        "--name", instance.name,
        "--record", instance.record,
        "--ref", instance.recordCommit,
        ...(instance.flows ? ["--flows", instance.flows] : []),
        ...passed,
      ],
      { stdio: "inherit" }
    );
  }
}
