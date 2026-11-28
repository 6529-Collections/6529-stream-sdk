#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
/**
 * What the library costs: the size of the package as npm would publish it, and what a page
 * pulls in for a few typical imports once a bundler has dropped what it does not use.
 *
 *   npm run build && npm run size
 *
 * Each case is bundled with esbuild (minified, viem left out, since a site has viem already)
 * from the built `dist/`, the same files a consumer's bundler sees. Nothing is written.
 */
import { execSync } from "node:child_process";
import { gzipSync } from "node:zlib";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const ENTRY = "./dist/index.js";
const kB = (bytes) => `${(bytes / 1000).toFixed(1)} kB`;

const CASES = [
  ["readWorkPage and the instance (a work page)", `import { readWorkPage, sepoliaR10 } from "${ENTRY}"; console.log(readWorkPage, sepoliaR10);`],
  ["readWork and the instance (a list page)", `import { readWork, sepoliaR10 } from "${ENTRY}"; console.log(readWork, sepoliaR10);`],
  ["placeBid and the instance (a bid button)", `import { placeBid, sepoliaR10 } from "${ENTRY}"; console.log(placeBid, sepoliaR10);`],
  ["itemHash alone (hashing only)", `import { itemHash } from "${ENTRY}"; console.log(itemHash);`],
  ["one ABI (stream-sdk/abis/Stream6529)", `import { stream6529Abi } from "./dist/generated/abis/Stream6529.js"; console.log(stream6529Abi);`],
  ["everything (import *)", `import * as sdk from "${ENTRY}"; console.log(sdk);`],
];

const packed = JSON.parse(execSync("npm pack --dry-run --json --ignore-scripts", { cwd: ROOT, encoding: "utf8" }))[0];
console.log(`package: ${kB(packed.size)} packed, ${kB(packed.unpackedSize)} unpacked, ${packed.entryCount} files`);
console.log("");
console.log("| A page that imports | Minified | Gzipped | ABIs pulled in |");
console.log("| --- | --- | --- | --- |");
for (const [label, contents] of CASES) {
  const result = await build({
    stdin: { contents, resolveDir: ROOT, loader: "js" },
    bundle: true,
    minify: true,
    format: "esm",
    platform: "browser",
    external: ["viem", "viem/*"],
    write: false,
    metafile: true,
    logLevel: "silent",
  });
  const output = result.outputFiles[0].contents;
  const abis = Object.entries(Object.values(result.metafile.outputs)[0].inputs)
    .filter(([path, input]) => path.includes("generated/abis/") && input.bytesInOutput > 0)
    .map(([path]) => path.split("/").at(-1).replace(".js", ""));
  console.log(`| ${label} | ${kB(output.length)} | ${kB(gzipSync(output).length)} | ${abis.length ? `${abis.length}: ${abis.join(", ")}` : "none"} |`);
}
