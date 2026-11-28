// SPDX-License-Identifier: Apache-2.0
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    // The live and fork suites need a network; they have their own configs.
    exclude: ["test/live/**", "test/fork/**"],
  },
});
