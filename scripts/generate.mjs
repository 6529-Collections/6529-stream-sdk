#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
/**
 * Writes src/generated/ from a checkout of the contracts repository (6529-stream):
 * the addresses of one instance from its deployment record, and the ABIs of the
 * commit that instance was built from. Nothing under src/generated/ is typed by hand.
 *
 *   node scripts/generate.mjs \
 *     --contracts ../6529-stream \
 *     --name sepolia-r9 \
 *     --record deployments/11155111/core-1795840548.json \
 *     --flows deployments/11155111/flows/r9.json
 *
 *   --contracts    a 6529-stream checkout (its git history is read, not its working tree)
 *   --ref      the commit to read the record and the flows file from (default: HEAD)
 *   --record   the instance's deployment record, relative to the checkout
 *   --flows    optional: the instance's flows file, whose `openGate` names the test gate
 *   --check    write nothing; exit 1 if src/generated/ differs from what would be written
 *   --no-abis  write and compare the instance's own file only. The library has one set of
 *              ABIs, those of its newest instance; an older instance is generated with this.
 *   --also-generated a,b   files of src/generated/ that other runs write (another instance,
 *              the index of instances), so --check does not report them as stale
 *   --committed-gate-abi   take the gate's ABI as committed, for a checkout with no Foundry
 *              build (CI). Everything else is still generated and compared.
 *
 * Where each thing comes from:
 * - addresses, chain ID, start block: the record at --ref. It must say `confirmed: true`.
 * - ABIs: `abi/<Name>.json` at the record's `sourceCommit`, the commit the instance was
 *   deployed from, each checked against the SHA-256 in that commit's `abi/manifest.json`.
 *   The two edition auctions forward part of their surface to a lens, so their ABI is
 *   `abi/full/<Name>.json`: the one to call the deployed address with.
 * - the protocol's own strings (EIP-712 domain names and version, and the labels that start
 *   each hash): read out of the Solidity source at the record's `sourceCommit`, found by
 *   identifier and not by file name, so a rename in the contracts is picked up by generating
 *   again. The library hard-codes none of them, and the tests check each against what the
 *   deployed code computes.
 * - the test gate (SepoliaOpenGate): its address from the flows file; its ABI from the
 *   Foundry build output of the checkout (`out/`), which must be built from --ref with the
 *   gate's source unchanged. The contracts repository exports no ABI file for it.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { getAddress, keccak256, toBytes } from "viem";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const OUT = join(ROOT, "src", "generated");

/** The contracts the library calls, with the ABI file each is read from. */
const ABIS = [
  ["Accounts", "abi/Accounts.json"],
  ["ClaimRouter", "abi/ClaimRouter.json"],
  ["ConsolidationAdapter", "abi/ConsolidationAdapter.json"],
  ["RevenueEscrow", "abi/RevenueEscrow.json"],
  ["ContentStore", "abi/ContentStore.json"],
  ["EconomicsResolver", "abi/EconomicsResolver.json"],
  ["Eip712CurationVerifier", "abi/Eip712CurationVerifier.json"],
  ["EnglishAuction", "abi/EnglishAuction.json"],
  ["IndependentEditionAuction", "abi/full/IndependentEditionAuction.json"],
  ["IndependentStream6529", "abi/IndependentStream6529.json"],
  ["IndependentStreamDeployer", "abi/IndependentStreamDeployer.json"],
  ["IndependentStreamEditions6529", "abi/IndependentStreamEditions6529.json"],
  ["IndependentStreamRegistry", "abi/IndependentStreamRegistry.json"],
  ["PackageRegistry", "abi/PackageRegistry.json"],
  ["SaleStarter", "abi/SaleStarter.json"],
  ["SplitLedger", "abi/SplitLedger.json"],
  ["StatementLog", "abi/StatementLog.json"],
  ["Stream6529", "abi/Stream6529.json"],
  ["StreamEditions6529", "abi/StreamEditions6529.json"],
  ["StreamTerms", "abi/StreamTerms.json"],
  ["StreamWorkFacts6529", "abi/StreamWorkFacts6529.json"],
  ["UniformEditionAuction", "abi/full/UniformEditionAuction.json"],
  ["WorkDelivery", "abi/WorkDelivery.json"],
  ["WorkRules", "abi/WorkRules.json"],
  ["StreamDirectory6529", "abi/StreamDirectory6529.json"],
  ["GovernedVault", "abi/GovernedVault.json"],
];

/** The record's contract names the library needs, under the names the library uses. */
const ADDRESSES = {
  accounts: "Accounts",
  claimRouter: "ClaimRouter",
  consolidationAdapter: "ConsolidationAdapter",
  feeVault: "FeeRecipientVault",
  revenueEscrow: "RevenueEscrow",
  contentStore: "ContentStore",
  curationVerifier: "CurationVerifier",
  economics: "EconomicsResolver",
  englishAuction: "EnglishAuction",
  editionAuction: "UniformEditionAuction",
  independentEditionAuction: "IndependentEditionAuction",
  independentRegistry: "IndependentStreamRegistry",
  independent721Deployer: "IndependentStream721Deployer",
  independentEditionsDeployer: "IndependentStreamEditionsDeployer",
  museumVault: "MuseumVault",
  packageRegistry: "PackageRegistry",
  renderer: "Renderer",
  saleStarter: "SaleStarter",
  splitLedger: "SplitFactory",
  statementLog: "StatementLog",
  stream: "Stream6529",
  streamDirectory: "StreamDirectory6529",
  streamEditions: "StreamEditions6529",
  streamTerms: "StreamTerms",
  workDelivery: "WorkDelivery",
  workFacts: "StreamWorkFacts6529",
  workRules: "WorkRules",
};

const GATE_SOURCE = "script/sepolia/SepoliaOpenGate.sol";
const GATE_ARTIFACT = "out/SepoliaOpenGate.sol/SepoliaOpenGate.json";
const REPOSITORY = "https://github.com/6529-Collections/6529-stream";

function fail(message) {
  console.error(`generate: ${message}`);
  process.exit(1);
}

function parseArgs(argv) {
  const args = { ref: "HEAD", check: false };
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    if (flag === "--check") {
      args.check = true;
      continue;
    }
    if (flag === "--committed-gate-abi") {
      args.committedGateAbi = true;
      continue;
    }
    if (flag === "--no-abis") {
      args.noAbis = true;
      continue;
    }
    if (flag === "--also-generated") {
      args.alsoGenerated = (argv[++i] ?? "").split(",").filter(Boolean);
      continue;
    }
    if (!["--contracts", "--ref", "--name", "--record", "--flows"].includes(flag)) fail(`unknown flag ${flag}`);
    const value = argv[++i];
    if (value === undefined || value.startsWith("--")) fail(`${flag} needs a value`);
    args[flag.slice(2)] = value;
  }
  for (const required of ["contracts", "name", "record"]) {
    if (!args[required]) fail(`--${required} is required`);
  }
  if (!/^[a-z][a-z0-9-]*$/.test(args.name)) fail("--name must be lower case letters, digits and dashes");
  return args;
}

function git(works, ...args) {
  return execFileSync("git", ["-C", works, ...args], { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
}

function show(works, ref, path) {
  try {
    return git(works, "show", `${ref}:${path}`);
  } catch {
    return fail(`${path} does not exist at ${ref}`);
  }
}

function camel(name) {
  return name.charAt(0).toLowerCase() + name.slice(1);
}

function header(lines) {
  return ["// SPDX-License-Identifier: Apache-2.0", "// Generated by scripts/generate.mjs. Do not edit: run `npm run generate` instead.", ...lines.map((l) => `// ${l}`), ""].join("\n");
}

function abiModule(name, abi, source) {
  return `${header([source])}export const ${camel(name)}Abi = ${JSON.stringify(abi, null, 2)} as const;\n`;
}

/**
 * One string of the protocol, read from the Solidity source at `commit`. `find` narrows the
 * files (a fixed string every candidate file contains) and `pattern` captures the string. It
 * must be found, and be the same wherever it is found.
 */
function sourceString(works, commit, what, find, pattern) {
  let files;
  try {
    files = git(works, "grep", "-l", "-F", "-e", find, commit, "--", "src").trim().split("\n");
  } catch {
    return fail(`${what}: nothing under src/ contains ${JSON.stringify(find)} at ${commit}`);
  }
  const found = new Set();
  for (const file of files) {
    const text = show(works, commit, file.slice(commit.length + 1));
    for (const match of text.matchAll(pattern)) found.add(match[1]);
  }
  if (found.size !== 1) fail(`${what}: expected one value in the source at ${commit}, found ${found.size}`);
  return [...found][0];
}

/** The protocol's strings at `commit`: the header says where each comes from. */
function protocolOf(works, commit) {
  const constant = (identifier) =>
    sourceString(works, commit, identifier, identifier, new RegExp(`\\b${identifier}\\s*=\\s*"([^"]+)"\\s*;`, "g"));
  const label = (identifier) =>
    sourceString(works, commit, identifier, identifier, new RegExp(`\\b${identifier}\\s*=\\s*keccak256\\(\\s*"([^"]+)"\\s*\\)\\s*;`, "g"));
  const eip712 = (contract) =>
    sourceString(works, commit, `${contract} domain`, `contract ${contract} is`, /\bEIP712\(\s*"([^"]+)"\s*,\s*"[^"]+"\s*\)/g);
  // Each signing contract passes its own version to EIP712(name, version): a literal, or the
  // shared DOMAIN_VERSION constant. It is read per contract and never assumed to be shared.
  const sharedVersion = constant("DOMAIN_VERSION");
  const versionOf = (contract) => {
    const literal = sourceString(works, commit, `${contract} domain version`, `contract ${contract} is`, /\bEIP712\(\s*[^,()]+,\s*("[^"]+"|[\w.]*DOMAIN_VERSION)\s*\)/g);
    return literal.startsWith('"') ? literal.slice(1, -1) : sharedVersion;
  };
  // The module slots: the constants of `library Slots`, each a short ASCII name stored as
  // bytes32, with the kind of contract that has the slot from its comment.
  let slotFiles;
  try {
    slotFiles = git(works, "grep", "-l", "-F", "-e", "library Slots", commit, "--", "src").trim().split("\n");
  } catch {
    return fail(`no library Slots under src/ at ${commit}`);
  }
  if (slotFiles.length !== 1) fail("library Slots is declared in more than one file");
  const slotsBody = /library Slots\s*\{([\s\S]*?)\n\}/.exec(show(works, commit, slotFiles[0].slice(commit.length + 1)))?.[1];
  if (!slotsBody) fail("library Slots could not be read");
  const slots = [...slotsBody.matchAll(/\/\/\/ @dev (Token contracts|Directory): ([^\n]*(?:\n\s*\/\/\/[^\n]*)*)\n\s*bytes32 internal constant (\w+)\s*=\s*"(\w+)"\s*;/g)].map(
    (match) => ({
      name: match[4],
      on: match[1] === "Directory" ? "directory" : "token",
      what: match[2].replace(/\n\s*\/\/\/\s*/g, " ").trim(),
    })
  );
  if (slots.length === 0 || slots.length !== (slotsBody.match(/bytes32 internal constant/g) ?? []).length) {
    fail("not every constant of library Slots could be read");
  }
  // Every vault is created with the same init code (`SplitVault.INIT_CODE`, a hex constant of
  // the source), so a vault's address follows from its payee list alone. Its keccak256 is the
  // ledger's `walletInitCodeHash`.
  let vaultFiles;
  try {
    vaultFiles = git(works, "grep", "-l", "-F", "-e", "library SplitVault", commit, "--", "src").trim().split("\n");
  } catch {
    return fail(`no library SplitVault under src/ at ${commit}`);
  }
  if (vaultFiles.length !== 1) fail("library SplitVault is declared in more than one file");
  const initCode = /\bINIT_CODE\s*=\s*((?:hex"[0-9a-fA-F]*"\s*)+);/.exec(show(works, commit, vaultFiles[0].slice(commit.length + 1)))?.[1];
  if (!initCode) fail("SplitVault.INIT_CODE could not be read");
  const vaultInitCodeHash = keccak256(`0x${[...initCode.matchAll(/hex"([0-9a-fA-F]*)"/g)].map((match) => match[1]).join("")}`);
  // The Independent consent tag. Later code has it as a hashed constant like its siblings
  // (INDEPENDENT_CONSENT_DOMAIN = keccak256("...")), encoded as a bytes32; r9 has a string
  // literal inside the abi.encode, encoded as a string. Which one is read from the source.
  let consentIsConstant = true;
  try {
    git(works, "grep", "-q", "-F", "-e", "INDEPENDENT_CONSENT_DOMAIN", commit, "--", "src");
  } catch {
    consentIsConstant = false;
  }
  if (consentIsConstant) {
    // The function must use the constant, and nothing else, as the first word.
    sourceString(works, commit, "independentConsent uses the constant", "function independentConsent", /abi\.encode\(\s*(INDEPENDENT_CONSENT_DOMAIN)\s*,\s*itemHash\s*,\s*royaltyRate\s*\)/g);
  }
  return {
    slots,
    vaultInitCodeHash,
    independentConsentTag: consentIsConstant ? "bytes32" : "string",
    domainVersions: {
      packageRegistry: versionOf("PackageRegistry"),
      curationVerifier: versionOf("Eip712CurationVerifier"),
      accounts: versionOf("Accounts"),
      workRules: versionOf("WorkRules"),
      splitLedger: versionOf("SplitLedger"),
      statementLog: versionOf("StatementLog"),
    },
    domainNames: {
      packageRegistry: constant("PACKAGE_REGISTRY_NAME"),
      curationVerifier: constant("CURATION_VERIFIER_NAME"),
      accounts: constant("ARTIST_REGISTRY_NAME"),
      workRules: sourceString(works, commit, "WorkRules domain", "contract WorkRules is", /\bstring public constant NAME\s*=\s*"([^"]+)"\s*;/g),
      splitLedger: eip712("SplitLedger"),
      statementLog: eip712("StatementLog"),
    },
    labels: {
      packageItem: label("PACKAGE_ITEM_DOMAIN"),
      media: label("MEDIA_DOMAIN"),
      independentListing: label("LISTING_DOMAIN"),
      workState: label("STATE_DOMAIN"),
      independentConsent: consentIsConstant
        ? label("INDEPENDENT_CONSENT_DOMAIN")
        : sourceString(works, commit, "independentConsent", "function independentConsent", /abi\.encode\(\s*"([^"]+)"\s*,\s*itemHash\s*,\s*royaltyRate\s*\)/g),
    },
  };
}

/** The first `openGate` value anywhere in a flows file. */
function findGate(node) {
  if (node === null || typeof node !== "object") return null;
  if (typeof node.openGate === "string") return node.openGate;
  for (const value of Object.values(node)) {
    const found = findGate(value);
    if (found) return found;
  }
  return null;
}

function build(args) {
  const works = resolve(args.contracts);
  const ref = git(works, "rev-parse", args.ref).trim();
  const record = JSON.parse(show(works, ref, args.record));
  if (record.confirmed !== true) fail("the record is not confirmed");
  if (!Number.isSafeInteger(record.chainId)) fail("the record has no chain ID");
  // This release is for test networks only; the library refuses any other chain too.
  if (![11155111, 31337].includes(record.chainId)) fail(`chain ${record.chainId} is not a test network this release supports`);
  if (!Number.isSafeInteger(record.startBlock)) fail("the record has no start block");
  if (!/^[0-9a-f]{40}$/.test(record.sourceCommit ?? "")) fail("the record has no source commit");
  const source = record.sourceCommit;

  const files = new Map();
  const manifest = JSON.parse(show(works, source, "abi/manifest.json"));
  const sums = new Map(manifest.contracts.map((entry) => [entry.abi, entry.sha256]));
  const exported = [];
  // The access manager's contract is named by the source (and may be renamed there): the one
  // deployable contract of the manifest whose name ends in "AccessManager". It is exported
  // under a fixed name, `accessManagerAbi`.
  const managerEntries = manifest.contracts.filter((entry) => entry.kind === "contract" && entry.name.endsWith("AccessManager"));
  if (managerEntries.length !== 1) fail("abi/manifest.json does not list exactly one access manager");
  for (const [name, path] of [...ABIS, ["AccessManager", `abi/${managerEntries[0].abi}`]]) {
    const text = show(works, source, path);
    // The manifest lists the plain ABI files; the merged ones under abi/full/ are not in it.
    const listed = sums.get(path.slice("abi/".length));
    if (!path.startsWith("abi/full/")) {
      if (!listed) fail(`${path} is not in abi/manifest.json at ${source}`);
      if (createHash("sha256").update(text).digest("hex") !== listed) fail(`${path} does not match its manifest hash`);
    }
    if (path.startsWith("abi/full/")) {
      // A merged ABI is the contract's ABI plus its lens's, and both of those are in the
      // manifest: every entry of the merged file must be an entry of one of them, and no
      // entry of the contract's own ABI may be missing.
      const part = (file) => {
        const partText = show(works, source, `abi/${file}`);
        if (createHash("sha256").update(partText).digest("hex") !== sums.get(file)) fail(`abi/${file} does not match its manifest hash`);
        return JSON.parse(partText).map((entry) => JSON.stringify(entry));
      };
      const own = part(`${name}.json`);
      const allowed = new Set([...own, ...part(`${name}Lens.json`)]);
      const merged = JSON.parse(text).map((entry) => JSON.stringify(entry));
      if (merged.some((entry) => !allowed.has(entry))) fail(`${path} has an entry that is in neither ${name}.json nor ${name}Lens.json`);
      if (own.some((entry) => !merged.includes(entry) && !JSON.parse(entry).type.match(/^(constructor|fallback|receive)$/))) {
        fail(`${path} is missing an entry of ${name}.json`);
      }
    }
    files.set(`abis/${name}.ts`, abiModule(name, JSON.parse(text), `${REPOSITORY}/blob/${source}/${path}`));
    exported.push(name);
  }

  const addresses = {};
  for (const [key, recordName] of Object.entries(ADDRESSES)) {
    const value = record[recordName];
    if (typeof value !== "string") fail(`the record has no ${recordName}`);
    addresses[key] = getAddress(value);
  }
  // The access manager is recorded under the contracts' own name for it, which the source may
  // change: the one entry of the record whose name ends in "AccessManager".
  const managers = Object.entries(record.contracts ?? {}).filter(([name]) => name.endsWith("AccessManager"));
  if (managers.length !== 1) fail("the record does not name exactly one access manager");
  addresses.accessManager = getAddress(managers[0][1].address);
  // The network (the account that governs the instance) is in the genesis file the record names.
  if (typeof record.genesisConfig !== "string") fail("the record names no genesis file");
  const genesis = JSON.parse(show(works, ref, record.genesisConfig));
  if (typeof genesis.network !== "string") fail(`${record.genesisConfig} names no network`);
  const network = getAddress(genesis.network);
  // Who may call what, as the genesis file sets it: roles, their holders at launch, the role
  // each governed function needs, and the settings with their launch values. Deployed
  // addresses replace the genesis file's placeholders, by contract name.
  const addressOf = (name) => {
    const value = record[name] ?? record.contracts?.[name]?.address;
    if (typeof value !== "string") fail(`the record has no address for ${name}`);
    return getAddress(value);
  };
  // Every deployed contract of the record: its address, the Solidity contract it is an
  // instance of, and that contract's source file at the commit the instance was built from.
  // The contract comes from the genesis file's artifact for a governed contract, else from the
  // ABI manifest by name, else from a search of the source for a contract of that name; three
  // record names are roles, not contract names, and are mapped here.
  const ROLE_NAMES = { SplitFactory: "SplitLedger", IndependentStream721Deployer: "IndependentStreamDeployer", IndependentStreamEditionsDeployer: "IndependentStreamDeployer" };
  const artifacts = new Map([...genesis.contracts, genesis.manager].map((entry) => [entry.name, entry.artifact]));
  const manifestSources = new Map(manifest.contracts.filter((entry) => entry.kind === "contract").map((entry) => [entry.name, entry.source]));
  const sourceOf = (recordName) => {
    const artifact = artifacts.get(recordName);
    if (artifact) return { path: artifact.split(":")[0], contract: artifact.split(":")[1] };
    const contract = ROLE_NAMES[recordName] ?? recordName;
    if (manifestSources.has(contract)) return { path: manifestSources.get(contract), contract };
    let found;
    try {
      found = git(works, "grep", "-l", "-E", `^(abstract )?contract ${contract}\\b`, source, "--", "src", "script").trim().split("\n");
    } catch {
      found = [];
    }
    if (found.length !== 1) fail(`no single source file declares contract ${contract} (record name ${recordName})`);
    return { path: found[0].slice(source.length + 1), contract };
  };
  const contracts = Object.fromEntries(
    Object.entries(record.contracts).map(([recordName, entry]) => {
      const { path, contract } = sourceOf(recordName);
      show(works, source, path);
      return [recordName, { address: getAddress(entry.address), contract, source: path, sourceUrl: `${REPOSITORY}/blob/${source}/${path}`, deployedInBlock: entry.block, codeHash: entry.codehash }];
    })
  );
  if (typeof record.delegation !== "string") fail("the record names no delegation contract");

  const governance = {
    roles: genesis.roles.map((role) => ({
      id: String(role.id),
      name: role.name,
      executionDelay: role.executionDelay,
      grantDelay: role.grantDelay,
      heldByNetwork: role.network === true,
    })),
    holdersAtGenesis: genesis.holders.map((holder) => ({ role: holder.role, account: getAddress(holder.account), label: holder.label })),
    functions: [...genesis.contracts, { ...genesis.manager, functions: genesis.manager.functions.filter((entry) => entry.signature) }].flatMap((contract) =>
      contract.functions.map((entry) => ({
        contract: contract.name,
        address: addressOf(contract.name),
        signature: entry.signature,
        selector: entry.selector,
        role: entry.role,
        delay: entry.delay,
        ...(entry.note ? { note: entry.note } : {}),
      }))
    ),
    settings: genesis.settings.map((setting) => ({
      contract: setting.contract,
      address: addressOf(setting.contract),
      getter: setting.getter,
      atGenesis: String(setting.launch),
    })),
  };

  let gate = null;
  if (args.flows) {
    const found = findGate(JSON.parse(show(works, ref, args.flows)));
    if (!found) fail(`${args.flows} names no openGate`);
    // The build under out/ is the checkout's own, so it is used only from a checkout at --ref.
    // With --committed-gate-abi nothing of the working tree is read, and any commit will do.
    if (!args.committedGateAbi) {
      if (git(works, "status", "--porcelain", "--", GATE_SOURCE).trim() !== "") fail(`${GATE_SOURCE} is modified`);
      if (git(works, "rev-parse", "HEAD").trim() !== ref) fail("the checkout is not at --ref, so out/ is not its build");
    }
    const artifact = join(works, GATE_ARTIFACT);
    const gateFile = "abis/SepoliaOpenGate.ts";
    if (args.committedGateAbi) {
      // For a checkout without a Foundry build (CI): the gate's ABI is taken as committed and
      // is the one thing this run does not verify. Everything else is.
      const committed = join(OUT, gateFile);
      if (!existsSync(committed)) fail(`${gateFile} is not committed`);
      files.set(gateFile, readFileSync(committed, "utf8").replace(/\r\n/g, "\n"));
    } else {
      if (!existsSync(artifact)) fail(`${GATE_ARTIFACT} is missing: run forge build in the checkout`);
      const built = JSON.parse(readFileSync(artifact, "utf8"));
      // The compiler records the keccak256 of each source it compiled. It must be the source
      // at --ref, or the build output is stale and its ABI may be another version's.
      const compiled = built.metadata?.sources?.[GATE_SOURCE]?.keccak256;
      const atRef = keccak256(toBytes(show(works, ref, GATE_SOURCE)));
      const atRefCrlf = keccak256(toBytes(show(works, ref, GATE_SOURCE).replace(/\r?\n/g, "\r\n")));
      if (compiled !== atRef && compiled !== atRefCrlf) fail(`${GATE_ARTIFACT} was not built from ${GATE_SOURCE} at ${ref}: run forge build`);
      files.set(gateFile, abiModule("SepoliaOpenGate", built.abi, `Foundry build of ${REPOSITORY}/blob/${ref}/${GATE_SOURCE}`));
    }
    exported.push("SepoliaOpenGate");
    gate = getAddress(found);
  }

  exported.sort();
  files.set(
    "abis/index.ts",
    `${header([`ABIs of ${REPOSITORY} at ${source}.`])}${exported.map((name) => `export { ${camel(name)}Abi } from "./${name}.js";`).join("\n")}\n`
  );

  const constant = args.name.replace(/-([a-z0-9])/g, (_, c) => c.toUpperCase());
  const lines = [
    header([`${REPOSITORY}/blob/${ref}/${args.record}`]),
    `/** The \`${args.name}\` instance, as its deployment record states it. */`,
    `export const ${constant} = {`,
    `  name: ${JSON.stringify(args.name)},`,
    `  chainId: ${record.chainId},`,
    `  /** The first block of the deployment: scan events from here. */`,
    `  startBlock: ${record.startBlock}n,`,
    `  /** The commit of the contracts repository the instance was built from. */`,
    `  sourceCommit: ${JSON.stringify(source)},`,
    `  /** The deployment record, and the commit it was read at. */`,
    `  record: ${JSON.stringify(args.record)},`,
    `  recordCommit: ${JSON.stringify(ref)},`,
    `  /** The 6529 delegation contract the instance reads consolidations from. */`,
    `  delegation: ${JSON.stringify(getAddress(record.delegation))},`,
    `  /** The account that governs the instance (on a test instance, a throwaway multisig). */`,
    `  network: ${JSON.stringify(network)},`,
    `  addresses: {`,
    ...Object.entries(addresses).map(([key, value]) => `    ${key}: ${JSON.stringify(value)},`),
    `  },`,
    `  /** The name each address has in the deployment record, for building an instance from another record of the same code. */`,
    `  recordNames: ${JSON.stringify({ ...ADDRESSES, accessManager: managers[0][0] }, null, 2).replace(/\n/g, "\n  ")},`,
    `  /** The test-only open gate (SepoliaOpenGate), or null where the instance has none. */`,
    `  openGate: ${gate ? JSON.stringify(gate) : "null"},`,
    `  /** The protocol's own strings, read from the Solidity source at \`sourceCommit\`. */`,
    `  protocol: ${JSON.stringify(protocolOf(works, source), null, 2).replace(/\n/g, "\n  ")},`,
    `  /** Every deployed contract by its name in the record: address, Solidity contract and source file at \`sourceCommit\`. */`,
    `  contracts: ${JSON.stringify(contracts, null, 2).replace(/\n/g, "\n  ")},`,
    `  /** Who may call what, as the genesis file (${record.genesisConfig}) sets it. */`,
    `  governance: ${JSON.stringify(governance, null, 2).replace(/\n/g, "\n  ")},`,
    `} as const;`,
    "",
  ];
  files.set(`${constant}.ts`, lines.join("\n"));
  if (args.noAbis) for (const path of [...files.keys()]) if (path.startsWith("abis/")) files.delete(path);
  return files;
}

function existing(dir, prefix = "") {
  const found = new Map();
  if (!existsSync(dir)) return found;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) for (const [k, v] of existing(join(dir, entry.name), relative)) found.set(k, v);
    else found.set(relative, readFileSync(join(dir, entry.name), "utf8"));
  }
  return found;
}

const args = parseArgs(process.argv.slice(2));
const files = build(args);
if (args.check) {
  const current = existing(OUT);
  const differing = [...files].filter(([path, text]) => (current.get(path) ?? "").replace(/\r\n/g, "\n") !== text).map(([path]) => path);
  const others = new Set(args.alsoGenerated ?? []);
  const stale = [...current.keys()].filter((path) => !files.has(path) && !others.has(path) && !(args.noAbis && path.startsWith("abis/")));
  if (differing.length > 0) fail(`src/generated/ is out of date: ${differing.join(", ")}`);
  if (stale.length > 0) fail(`src/generated/ holds files the generator does not write: ${stale.join(", ")}`);
  console.log(`generate: src/generated/ matches (${files.size} files)`);
} else {
  if (!args.noAbis) rmSync(join(OUT, "abis"), { recursive: true, force: true });
  for (const [path, text] of files) {
    const target = join(OUT, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, text);
  }
  console.log(`generate: wrote ${files.size} files to src/generated/`);
}
