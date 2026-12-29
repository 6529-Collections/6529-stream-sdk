#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
/**
 * Writes docs/reference.md: every exported function of the library with what it does and the
 * contract function it calls, taken from the doc comment above it in the source. The page is
 * generated so that it cannot drift from the code.
 *
 * A function's table row holds the first paragraph of its comment, which must be 40 words or
 * fewer: a table cell holds a short phrase. The comment's other paragraphs go under the table
 * as that function's notes.
 *
 *   npm run reference            # write docs/reference.md
 *   npm run reference -- --check # exit 1 if docs/reference.md is out of date (CI runs this)
 *
 * A function without a doc comment, or (outside the helpers listed below) without a
 * `Contract:` paragraph, fails the run: every function must say what it rests on.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const TARGET = join(ROOT, "docs", "reference.md");

/** The sections of the reference, in order, and the files each one covers. */
const SECTIONS = [
  ["Instance and chain guard", "Which deployment, and the check that a client is on its chain.", ["src/instance.ts"]],
  ["Hashing", "Every hash the contracts compute, computed locally. The unit tests compare each with the Solidity vectors (`test/solidity-vectors.test.ts`).", ["src/hashing/items.ts", "src/hashing/packages.ts", "src/hashing/content.ts", "src/hashing/ids.ts", "src/hashing/workState.ts", "src/hashing/vault.ts"]],
  ["Signed messages", "Every EIP-712 message the contracts check, as typed data. The unit tests compare each with the Solidity vectors (`test/solidity-vectors.test.ts`).", ["src/signing/messages.ts", "src/signing/signatures.ts"]],
  ["Encodings", "The byte encodings the contracts take as opaque `bytes`.", ["src/encoding.ts"]],
  ["Building an item", "From a draft to the item that is hashed, approved and signed.", ["src/items.ts", "src/primaryTerms.ts"]],
  ["Reads: works", "What the chain says about a work.", ["src/reads/workPage.ts", "src/reads/work.ts", "src/reads/metadata.ts"]],
  ["Reads: vaults", "Where sale proceeds and royalties wait, what the escrow holds, and whether a wallet is consolidated.", ["src/reads/vault.ts", "src/reads/money.ts"]],
  ["Reads: before creating", "What a creation flow checks before it signs or sends.", ["src/reads/creation.ts"]],
  ["Display", "Showing a verified file without giving it power over the page.", ["src/display.ts"]],
  ["Reads: sales", "The 1/1 auction and the edition auction.", ["src/reads/sale.ts", "src/reads/editionSale.ts"]],
  ["Reads: accounts", "Creator accounts and credits.", ["src/reads/accounts.ts"]],
  ["Reads: the network", "How the instance is governed.", ["src/reads/network.ts"]],
  ["Reads: chain helpers", "Time, deadlines and event scans.", ["src/reads/chain.ts"]],
  ["Files", "Fetching files and verifying them.", ["src/files/fetch.ts", "src/files/verify.ts"]],
  ["Actions: files", "Putting files into the content store.", ["src/actions/content.ts"]],
  ["Actions: a curated work", "The curated flow, through the test gate on a test instance.", ["src/actions/curated.ts"]],
  ["Actions: Independent Stream", "A creator's own contract.", ["src/actions/independent.ts"]],
  ["Actions: the 1/1 sale", "Bids, settlement, claims, restarts, refunds, rescued works and withdrawn bids on the English auction.", ["src/actions/sale.ts"]],
  ["Actions: the edition sale", "Edition bids, settlement and claims.", ["src/actions/editions.ts"]],
  ["Actions: the vaults", "Taking proceeds out of vaults, the escrow and the network's vaults, and signing the acceptance of a root replacement.", ["src/actions/vault.ts", "src/actions/money.ts"]],
  ["Actions: a work's record", "Record, license, royalty and powers after the mint.", ["src/actions/record.ts"]],
  ["Actions: accounts", "Changes to a creator account.", ["src/actions/accounts.ts"]],
  ["Actions: shared", "How every action checks, sends and signs.", ["src/actions/shared.ts"]],
  ["Errors", "Describing what a read or an action threw.", ["src/errors.ts"]],
];

/** Pure helpers that call no contract and mirror no single contract rule. */
const NO_CONTRACT = new Set([
  "assertInstanceChain", "instanceFromRecord", "contractAt", "allowClockDifferenceForTests", "vaultAddressOf", "splitChunks", "sha256Hex", "chunkData", "artistIdAddress", "signingDomains", "decodeStartCalldata", "cc0License", "testProfile",
  "chainTime", "chainDeadline", "isContractRevert", "orOnRevert", "scanEvents", "decodeStored", "assertDecoded", "verifyStored", "verifyFetched",
  "concatBytes", "randomSalt", "accountOf", "assertReady", "send", "sign", "startedTokenId", "tokenOfRef", "revertName", "gateOf", "txRequest", "defineInstance", "createLogCache", "isStreamSdkError", "describeError", "isEcdsaSignature",
]);

function fail(message) {
  console.error(`reference: ${message}`);
  process.exit(1);
}

/** Markdown links become their text, code stays, line breaks become spaces, and a pipe cannot break the table. */
function cell(text) {
  return text.replace(/\s*\n\s*\*?\s*/g, " ").replace(/\|/g, "\\|").trim();
}

/** The most words a function's row may hold in "What it does". */
const SUMMARY_WORDS = 40;

/**
 * One function's notes as a list item: its name, then each paragraph of the comment after the
 * first. List entries keep their boundaries while wrapped prose joins into one line. Code
 * blocks keep their lines, indented under the item.
 */
function compactList(lines) {
  const entries = [];
  for (const line of lines) {
    if (/^\s*(?:[-*+] |\d+[.)] )/.test(line) || entries.length === 0) entries.push(line);
    else entries[entries.length - 1] += ` ${line.trim()}`;
  }
  return entries.join("\n");
}

function noteItem(row) {
  const blocks = [];
  for (const paragraph of row.notes) {
    if (paragraph.startsWith("```")) {
      blocks.push({ literal: true, text: paragraph });
      continue;
    }
    // Text, then the list that follows it without a blank line.
    const lines = paragraph.split("\n");
    const listAt = lines.findIndex((line) => /^(- |\d+\. )/.test(line));
    const prose = (listAt === -1 ? lines : lines.slice(0, listAt)).join(" ").trim();
    if (prose) blocks.push({ literal: false, text: prose });
    if (listAt !== -1) blocks.push({ literal: true, text: compactList(lines.slice(listAt)) });
  }
  const out = [];
  blocks.forEach((block, index) => {
    const text = block.literal ? block.text.split("\n").map((line) => `  ${line}`.trimEnd()).join("\n") : `  ${block.text}`;
    if (index === 0 && !block.literal) out.push(`- \`${row.name}\`: ${block.text}`);
    else {
      if (index === 0) out.push(`- \`${row.name}\`:`);
      out.push("", text);
    }
  });
  return out;
}

function functionsOf(file) {
  const source = readFileSync(join(ROOT, file), "utf8");
  const found = [];
  const pattern = /(\/\*\*(?:(?!\*\/)[\s\S])*\*\/\s*)?export (?:async )?function (\w+)/g;
  for (const match of source.matchAll(pattern)) {
    const name = match[2];
    const comment = match[1];
    if (!comment) fail(`${file}: ${name} has no doc comment`);
    const body = comment
      .replace(/^\/\*\*\s?/, "")
      .replace(/\*\/\s*$/, "")
      .split("\n")
      .map((line) => line.replace(/^\s*\* ?/, ""))
      .join("\n")
      .trim();
    const paragraphs = body.split(/\n\s*\n/);
    const summary = paragraphs[0];
    const words = summary.split(/\s+/).filter(Boolean).length;
    if (words > SUMMARY_WORDS) fail(`${file}: the first paragraph of ${name}'s comment has ${words} words; a table cell holds at most ${SUMMARY_WORDS}. Move the rest to a second paragraph.`);
    const contract = paragraphs.find((paragraph) => paragraph.startsWith("Contract:"));
    if (!contract && !NO_CONTRACT.has(name)) fail(`${file}: ${name} does not say which contract function it rests on (a "Contract:" paragraph)`);
    const notes = paragraphs.slice(1).filter((paragraph) => !paragraph.startsWith("Contract:") && !paragraph.startsWith("@"));
    // The comment is split at blank lines, so a code block with a blank line inside would be cut in two.
    for (const note of notes) {
      if ((note.match(/```/g) ?? []).length % 2 === 1) fail(`${file}: a code block in ${name}'s comment holds a blank line; the page cannot show it. Remove the blank line.`);
    }
    found.push({ name, summary: cell(summary), notes, contract: contract ? cell(contract.slice("Contract:".length)) : "none: a local helper" });
  }
  return found;
}

const lines = [
  "<!-- Generated by scripts/reference.mjs from the doc comments in src/. Do not edit: run `npm run reference`. `npm run reference -- --check` exits 1 when this file is out of date. -->",
  "",
  "# Function reference",
  "",
  "Each exported function of the library is listed with what it does and the contract function, event or rule it rests on. \"none: a local helper\" marks a function that rests on none. A function with conditions, limits or errors has a note under its table. Each row and note is the doc comment above the function in `src/`. Links into `6529-stream` go to the contracts' source at commit `83b9ac91545f678439ea8d25f875c5c0e4d6936e`, and links to OpenZeppelin's `AccessManager` go to its `master` branch.",
  "",
];
let count = 0;
for (const [title, lead, files] of SECTIONS) {
  const rows = files.flatMap((file) => functionsOf(file).map((entry) => ({ ...entry, file })));
  if (rows.length === 0) continue;
  lines.push(`## ${title}`, "", lead, "", "| Function | What it does | Contract |", "| --- | --- | --- |");
  for (const row of rows) lines.push(`| [\`${row.name}\`](../${row.file}) | ${row.summary} | ${row.contract} |`);
  lines.push("");
  for (const row of rows.filter((entry) => entry.notes.length > 0)) lines.push(...noteItem(row), "");
  count += rows.length;
}
const text = `${lines.join("\n")}`;

if (process.argv.includes("--check")) {
  if (!existsSync(TARGET) || readFileSync(TARGET, "utf8").replace(/\r\n/g, "\n") !== text) {
    fail("docs/reference.md is out of date: run `npm run reference`");
  }
  console.log(`reference: docs/reference.md matches (${count} functions)`);
} else {
  mkdirSync(dirname(TARGET), { recursive: true });
  writeFileSync(TARGET, text);
  console.log(`reference: wrote ${count} functions to docs/reference.md`);
}
