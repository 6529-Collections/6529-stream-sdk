// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";

import * as sdk from "./helpers/exports.js";

describe("the contracts' size limits", () => {
  // Typed here by hand from src/interfaces/types/Limits.sol and src/content/ContentStore.sol of
  // the contracts repository, which hold the same values at the source commit of each instance.
  it("are exported with the values of Limits.sol and ContentStore.sol", () => {
    const exported = sdk as unknown as Record<string, unknown>;
    const expected = {
      MAX_PARTIES: 16,
      MAX_MEDIA_FILES: 32,
      MAX_LICENSE_ID_BYTES: 64,
      MAX_LOCATORS_PER_FILE: 16,
      MAX_URI_BYTES: 2_048,
      MAX_RECORD_BYTES: 12_288,
      MAX_ARTISTS: 16,
      MAX_PREVIEW_BYTES: 16_384,
      MAX_PROOF_DEPTH: 32,
      CHUNK_SIZE: 24_575,
      MAX_CHUNKS: 4_096,
      MAX_MIME_LENGTH: 64,
    };
    expect(Object.fromEntries(Object.keys(expected).map((name) => [name, exported[name]]))).toEqual(expected);
  });
});
