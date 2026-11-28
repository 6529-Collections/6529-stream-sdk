// SPDX-License-Identifier: Apache-2.0
import { defineConfig } from "vitest/config";

/** The actions, end to end, on a local anvil fork of Sepolia. Not part of CI: it needs anvil and an RPC. */
export default defineConfig({
  test: {
    include: ["test/fork/**/*.test.ts"],
    testTimeout: 600_000,
    hookTimeout: 120_000,
    fileParallelism: false,
  },
});
