// SPDX-License-Identifier: Apache-2.0
import { defineConfig } from "vitest/config";

import { instances } from "./src/generated/instances.js";

/**
 * The unit suite runs once for each instance of the library, as its own project: the hashes
 * and signatures against that instance's Solidity vectors, and everything else on its
 * addresses. test/helpers/instance.ts reads the name.
 */
export default defineConfig({
  test: {
    projects: Object.keys(instances).map((name) => ({
      test: {
        name,
        include: ["test/**/*.test.ts"],
        // The live and fork suites need a network; they have their own configs.
        exclude: ["test/live/**", "test/fork/**"],
        env: { STREAM_TEST_INSTANCE: name },
      },
    })),
  },
});
