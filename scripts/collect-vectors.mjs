#!/usr/bin/env node
/**
 * Turns the output of the Solidity vectors test into test/vectors/solidity.json.
 *
 * The test (vectors/SdkVectors.t.sol in this repository) runs inside a checkout of the
 * contracts repository, 6529-works, and prints one value per line:
 *
 *   SDKVEC <path> <hex|uint|str> <value>
 *
 * Usage, from this repository's root:
 *
 *   cp vectors/SdkVectors.t.sol <6529-works>/test/sdk/SdkVectors.t.sol
 *   (cd <6529-works> && forge test --match-path test/sdk/SdkVectors.t.sol -vv) > forge-output.txt
 *   node scripts/collect-vectors.mjs --works <6529-works> --output forge-output.txt
 *
 * The file records the commit of 6529-works the vectors came from and the SHA-256 of the
 * test that produced them, so anyone can produce the same file again.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const TEST_SOURCE = join(ROOT, "vectors", "SdkVectors.t.sol");
const TEST_PATH = "test/sdk/SdkVectors.t.sol";
const TARGET = join(ROOT, "test", "vectors", "solidity.json");

function fail(message) {
  console.error(`collect-vectors: ${message}`);
  process.exit(1);
}

function arg(name) {
  const index = process.argv.indexOf(`--${name}`);
  if (index === -1 || process.argv[index + 1] === undefined) fail(`--${name} is required`);
  return process.argv[index + 1];
}

/** LF line endings, so a Windows checkout hashes like any other. */
function normalized(path) {
  return readFileSync(path, "utf8").replace(/\r\n/g, "\n");
}

function sha256(text) {
  return createHash("sha256").update(text).digest("hex");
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

const works = resolve(arg("works"));
const output = readFileSync(arg("output"), "utf8");
if (!/Suite result: ok\./.test(output) || /\bFAIL\b|[1-9]\d* failed/.test(output)) fail("the forge run did not pass");

const source = normalized(TEST_SOURCE);
if (normalized(join(works, TEST_PATH)) !== source) fail(`${TEST_PATH} in the checkout differs from vectors/SdkVectors.t.sol`);
const git = (...args) => execFileSync("git", ["-C", works, ...args], { encoding: "utf8" }).trim();
const dirty = git("status", "--porcelain", "--", "src", "script", "lib", "foundry.toml");
if (dirty !== "") fail("the checkout has changes under src/, script/, lib/ or foundry.toml");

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
    repository: "https://github.com/6529-Collections/6529-works",
    commit: git("rev-parse", "HEAD"),
    test: TEST_PATH,
    testSha256: sha256(source),
    command: `forge test --match-path ${TEST_PATH} -vv`,
    note: "Signers are test keys: the private key of a signer label is keccak256 of the label's bytes.",
  },
  ...listify(vectors),
};
writeFileSync(TARGET, `${JSON.stringify(document, null, 2)}\n`);
console.log(`collect-vectors: wrote ${count} values to test/vectors/solidity.json`);
