// SPDX-License-Identifier: Apache-2.0
import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import * as library from "../src/index.js";
import * as testing from "../src/testing.js";

describe("the function reference", () => {
  const page = readFileSync(new URL("../docs/reference.md", import.meta.url), "utf8");
  // A function's row starts with its name, linked to the file that defines it.
  const listed = [...page.matchAll(/^\| \[`(\w+)`\]\(\.\.\/src\/[\w/.]+\)/gm)].map((match) => match[1] ?? "");

  it("is read: it lists the library's functions", () => {
    expect(listed.length).toBeGreaterThan(150);
    expect(listed).toContain("readWorkPage");
  });

  it("lists only what a site can import, from the package or from its testing entry", () => {
    const reachable = new Set([...Object.keys(library), ...Object.keys(testing)]);
    expect(listed.filter((name) => !reachable.has(name))).toEqual([]);
  });
});
