#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
/**
 * Produces the Solidity test vectors of one instance, in one command:
 *
 *   npm run vectors -- --contracts ../6529-stream --name sepolia-r10
 *
 * It copies vectors/SdkVectors.t.sol into the contracts checkout (test/sdk/), runs it with
 * forge, removes the copy again, and writes test/vectors/<name>.json from what the test
 * printed. The checkout must be at the commit you want vectors from: for an instance, a
 * commit whose `src/` is the instance's `sourceCommit` (the script checks this against
 * src/generated/ and refuses otherwise).
 *
 *   --contracts    a checkout of the contracts repository, with its submodules
 *   --name     the instance the vectors are for; the file is test/vectors/<name>.json
 *   --output   optional: use this saved forge output instead of running forge
 *
 * The test prints one value per line: `SDKVEC <path> <hex|uint|str> <value>`. The file
 * records the commit the vectors came from and the SHA-256 of the test that produced them.
 * Nothing in the test depends on the time or on randomness, so the same commit gives the
 * same file.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const TEST_SOURCE = join(ROOT, "vectors", "SdkVectors.t.sol");
const TEST_PATH = "test/sdk/SdkVectors.t.sol";
const COMMAND = ["test", "--match-path", TEST_PATH, "-vv"];

function fail(message) {
  console.error(`make-vectors: ${message}`);
  process.exit(1);
}

function option(name, required = true) {
  const index = process.argv.indexOf(`--${name}`);
  const value = index === -1 ? undefined : process.argv[index + 1];
  if (value === undefined && required) fail(`--${name} is required`);
  return value;
}

/** LF line endings, so a Windows checkout hashes like any other. */
function normalized(path) {
  return readFileSync(path, "utf8").replace(/\r\n/g, "\n");
}

function setPath(root, path, value) {
  const keys = path.split(".");
  let node = root;
  for (const key of keys.slice(0, -1)) {
    node[key] ??= {};
    node = node[key];
  }
  const last = keys.at(-1);
  if (last in node) fail(`duplicate vector ${path}`);
  node[last] = value;
}

/** An object whose keys are 0..n-1 (and an optional `length`) is a list. */
function listify(node) {
  if (node === null || typeof node !== "object") return node;
  const keys = Object.keys(node).filter((key) => key !== "length");
  const indexed = keys.every((key) => /^\d+$/.test(key));
  if (indexed && (keys.length > 0 || "length" in node)) {
    const length = "length" in node ? Number(node.length) : keys.length;
    if (keys.length !== length) fail("a list is missing entries");
    return Array.from({ length }, (_, index) => listify(node[index]));
  }
  return Object.fromEntries(Object.entries(node).map(([key, value]) => [key, listify(value)]));
}

const works = resolve(option("contracts"));
const name = option("name");
if (!/^[a-z][a-z0-9-]*$/.test(name)) fail(`--name must be lower case letters, digits and dashes; got "${name}"`);
const saved = option("output", false);
const git = (...args) => execFileSync("git", ["-C", works, ...args], { encoding: "utf8" }).trim();

if (git("status", "--porcelain", "--", "src", "script", "lib", "foundry.toml") !== "") {
  fail("the checkout has changes under src/, script/, lib/ or foundry.toml");
}
const commit = git("rev-parse", "HEAD");

// The vectors must come from the code the instance runs: src/ unchanged since its sourceCommit.
const generated = join(ROOT, "src", "generated", `${name.replace(/-([a-z0-9])/g, (_, c) => c.toUpperCase())}.ts`);
if (!existsSync(generated)) fail(`src/generated/ has no instance ${name}: run npm run generate first`);
const sourceCommit = /sourceCommit: "([0-9a-f]{40})"/.exec(readFileSync(generated, "utf8"))?.[1];
if (!sourceCommit) fail(`${generated} names no source commit`);
if (git("diff", "--stat", sourceCommit, commit, "--", "src") !== "") {
  fail(`src/ at ${commit} differs from the instance's source commit ${sourceCommit}`);
}

let output;
if (saved) {
  output = readFileSync(saved, "utf8");
} else {
  const target = join(works, TEST_PATH);
  const existed = existsSync(target);
  mkdirSync(dirname(target), { recursive: true });
  copyFileSync(TEST_SOURCE, target);
  try {
    const run = spawnSync("forge", COMMAND, { cwd: works, encoding: "utf8", maxBuffer: 512 * 1024 * 1024 });
    output = `${run.stdout ?? ""}\n${run.stderr ?? ""}`;
    if (run.status !== 0) {
      console.error(output.split("\n").filter((line) => !line.includes("SDKVEC")).slice(-40).join("\n"));
      fail("forge test failed");
    }
  } finally {
    if (!existed) rmSync(target);
  }
}
if (!/Suite result: ok\./.test(output) || /Suite result: FAILED/.test(output)) fail("the forge run did not pass");

const vectors = {};
let count = 0;
for (const line of output.split(/\r?\n/)) {
  const match = /^\s*SDKVEC (\S+) (hex|uint|str) (\S*)\s*$/.exec(line);
  if (!match) continue;
  const [, path, kind, raw] = match;
  const value = kind === "str" ? Buffer.from(raw.slice(2), "hex").toString("utf8") : raw;
  // setUp runs before every test, so its lines repeat with the same value.
  if (path.startsWith("env.")) {
    vectors.env ??= {};
    vectors.env[path.slice(4)] = value;
    continue;
  }
  setPath(vectors, path, value);
  count++;
}
if (count === 0) fail("no SDKVEC lines in the output");

const document = {
  source: {
    repository: "https://github.com/6529-Collections/6529-stream",
    commit,
    instance: name,
    instanceSourceCommit: sourceCommit,
    test: TEST_PATH,
    testSha256: createHash("sha256").update(normalized(TEST_SOURCE)).digest("hex"),
    command: `forge ${COMMAND.join(" ")}`,
    note: "Signers are test keys: the private key of a signer label is keccak256 of the label's bytes.",
  },
  ...listify(vectors),
};
const file = join(ROOT, "test", "vectors", `${name}.json`);
mkdirSync(dirname(file), { recursive: true });
writeFileSync(file, `${JSON.stringify(document, null, 2)}\n`);
console.log(`make-vectors: wrote ${count} values to test/vectors/${name}.json (contracts at ${commit})`);
