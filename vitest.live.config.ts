// SPDX-License-Identifier: Apache-2.0
import { defineConfig } from "vitest/config";

import { instances } from "./src/generated/instances.js";

/**
 * Read-only checks against the live Sepolia instances, once for each instance of the library
 * (test/helpers/instance.ts reads the name). Not part of CI: they need an RPC.
 */
export default defineConfig({
  test: {
    projects: Object.keys(instances).map((name) => ({
      test: {
        name,
        include: ["test/live/**/*.test.ts"],
        env: { STREAM_TEST_INSTANCE: name },
        testTimeout: 120_000,
        // A public RPC drops a request now and then; a check that is wrong fails every time.
        retry: 2,
      },
    })),
  },
});
