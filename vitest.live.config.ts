// SPDX-License-Identifier: Apache-2.0
import { defineConfig } from "vitest/config";

/** Read-only checks against the live Sepolia instance. Not part of CI: they need an RPC. */
export default defineConfig({
  test: {
    include: ["test/live/**/*.test.ts"],
    testTimeout: 120_000,
  },
});
