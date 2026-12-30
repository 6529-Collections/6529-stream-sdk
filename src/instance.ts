// SPDX-License-Identifier: Apache-2.0
import { getAddress, isAddress, type Address, type Client } from "viem";
import { getChainId } from "viem/actions";

import { StreamSdkError, UnsupportedChainError, WrongChainError } from "./errors.js";

/** One deployment of the 6529 Stream contracts, as its deployment record states it. */
export interface StreamInstance {
  /** The instance's name in the contracts repository, for example `sepolia-r13`. */
  readonly name: string;
  readonly chainId: number;
  /** The first block of the deployment: scan events from here. */
  readonly startBlock: bigint;
  /**
   * The commit of 6529-stream the instance was built from. The library's ABIs are those of its
   * newest instance (`latestInstance.sourceCommit`), which an older instance's calls still fit.
   */
  readonly sourceCommit: string;
  /** Explicit support recorded by the generator; absent or false means tagged primary terms must not be submitted. */
  readonly capabilities?: { readonly primarySaleTermsV1?: boolean };
  /** The deployment record in 6529-stream, and the commit it was read at. */
  readonly record: string;
  readonly recordCommit: string;
  /** The 6529 delegation contract the accounts module reads consolidations from. */
  readonly delegation: Address;
  /**
   * Every contract of the deployment by its name in the deployment record: its address, the
   * Solidity contract it is an instance of, and the source file at `sourceCommit`. Use it to
   * link a fact or an action to the code (`sourceUrl`), or an address to its name.
   */
  readonly contracts: Readonly<Record<string, DeployedContract>>;
  /** The account that governs the instance: on a test instance, a throwaway multisig. */
  readonly network: Address;
  readonly addresses: StreamAddresses;
  /** The name each address has in the deployment record (`Stream6529`, `SplitFactory`, ...). */
  readonly recordNames: Readonly<Record<keyof StreamAddresses, string>>;
  /**
   * The test-only open gate (`SepoliaOpenGate`), or null. With the gate open, nothing is
   * curated: every package anyone submits is approved. It exists on test instances only.
   */
  readonly openGate: Address | null;
  /** The protocol's own strings as this instance's contracts were built with them. */
  readonly protocol: StreamProtocol;
  /** Who may call what, as the instance's genesis file sets it. Read the live state with `readNetwork`. */
  readonly governance: StreamGovernance;
}

/** One deployed contract of an instance. */
export interface DeployedContract {
  readonly address: Address;
  /** The Solidity contract, for example `GovernedVault` for the record's `MuseumVault`. */
  readonly contract: string;
  /** The source file in the contracts repository, and its URL at the instance's `sourceCommit`. */
  readonly source: string;
  readonly sourceUrl: string;
  readonly deployedInBlock: number;
  readonly codeHash: string;
}

/**
 * The deployed contract at `address`, with its record name, or null. For a page that shows an
 * address and wants to say what it is and link its source.
 */
export function contractAt(instance: StreamInstance, address: Address): (DeployedContract & { readonly name: string }) | null {
  const wanted = address.toLowerCase();
  for (const [name, entry] of Object.entries(instance.contracts)) {
    if (entry.address.toLowerCase() === wanted) return { name, ...entry };
  }
  return null;
}

/** The governance table of an instance at genesis: roles, holders, governed functions, settings. */
export interface StreamGovernance {
  /** The roles of the access manager. `executionDelay` is the wait, in seconds, between scheduling and executing a call. */
  readonly roles: readonly {
    readonly id: string;
    readonly name: string;
    readonly executionDelay: number;
    readonly grantDelay: number;
    /** True for a role the network itself holds. */
    readonly heldByNetwork: boolean;
  }[];
  /** The accounts granted each role at genesis, besides the network. Later grants are not listed here. */
  readonly holdersAtGenesis: readonly { readonly role: string; readonly account: Address; readonly label: string }[];
  /** Every governed function: the contract, the function, and the role that may call it. */
  readonly functions: readonly {
    readonly contract: string;
    readonly address: Address;
    readonly signature: string;
    readonly selector: string;
    readonly role: string;
    readonly delay: number;
    readonly note?: string;
  }[];
  /** The network's settings and their values at genesis. */
  readonly settings: readonly { readonly contract: string; readonly address: Address; readonly getter: string; readonly atGenesis: string }[];
}

/**
 * The strings a deployment's contracts were compiled with: the EIP-712 domain names and the
 * labels that start each hash. They belong to an instance, not to the library: a later
 * deployment may be built from source that spells them differently, and then every hash and
 * every signature differs. They are generated from the Solidity source at the instance's
 * `sourceCommit` and never typed here.
 */
export interface StreamProtocol {
  /** The module slots: each one's name, the kind of contract that has it, and what it is for. */
  readonly slots: readonly { readonly name: string; readonly on: "token" | "directory"; readonly what: string }[];
  /**
   * keccak256 of the init code every vault (split wallet) is created with: the ledger's
   * `walletInitCodeHash`. With it a vault's address follows from its payee list alone.
   */
  readonly vaultInitCodeHash: `0x${string}`;
  /** The EIP-712 domain version of each signing contract, as each one passes it to its own domain. */
  readonly domainVersions: {
    readonly packageRegistry: string;
    readonly curationVerifier: string;
    readonly accounts: string;
    readonly workRules: string;
    readonly splitLedger: string;
    readonly statementLog: string;
  };
  /** The EIP-712 domain name of each signing contract. */
  readonly domainNames: {
    readonly packageRegistry: string;
    readonly curationVerifier: string;
    readonly accounts: string;
    readonly workRules: string;
    readonly splitLedger: string;
    readonly statementLog: string;
  };
  /** The labels hashed into each kind of hash, so one kind can never pass as another. */
  readonly labels: {
    /** Starts every item hash (keccak256 of it is `PACKAGE_ITEM_DOMAIN`). */
    readonly packageItem: string;
    /** Starts every media-list hash (`MEDIA_DOMAIN`). */
    readonly media: string;
    /** Starts every Independent Stream listing subject (`LISTING_DOMAIN`). */
    readonly independentListing: string;
    /** Starts every work state hash (`STATE_DOMAIN`). */
    readonly workState: string;
    /** Starts every Independent Stream collaborator consent; how it is encoded is `independentConsentTag`. */
    readonly independentConsent: string;
  };
  /**
   * How the consent label enters the hash: `"string"`, the label itself as an ABI string (the
   * r9 code), or `"bytes32"`, its keccak256 as one word like the other labels (later code:
   * `INDEPENDENT_CONSENT_DOMAIN`).
   */
  readonly independentConsentTag: "string" | "bytes32";
}

export interface StreamAddresses {
  /** `ClaimRouter`: batch claims across vaults. */
  readonly claimRouter: Address;
  /** `ConsolidationAdapter`: answers whether a wallet is consolidated with a root. */
  readonly consolidationAdapter: Address;
  /** The network's fee vault (a `GovernedVault`, recorded as `FeeRecipientVault`). */
  readonly feeVault: Address;
  /** `RevenueEscrow`: holds a payment that could not be delivered, until someone flushes it. */
  readonly revenueEscrow: Address;
  /** The access manager (an OpenZeppelin `AccessManager`): who may call each governed function, and after what wait. */
  readonly accessManager: Address;
  readonly accounts: Address;
  /** `AssetAllowlist`: the currencies sales accept, with each one's opening bid and least raise. */
  readonly assetAllowlist: Address;
  readonly contentStore: Address;
  readonly curationVerifier: Address;
  /** `DependencyRegistry`: the on-chain libraries a work's record may name. */
  readonly dependencyRegistry: Address;
  readonly economics: Address;
  /** The English auction: the first sale of every 1/1. */
  readonly englishAuction: Address;
  /** `EntropyModule`: delivers the seed of a work minted with a VRF seed. */
  readonly entropyModule: Address;
  /** `GovernanceConfigurator`: the contract that set the roles up at genesis. */
  readonly governanceConfigurator: Address;
  /** The edition auction of 6529 Stream Editions. */
  readonly editionAuction: Address;
  /** The edition auction of Independent Stream editions. */
  readonly independentEditionAuction: Address;
  readonly independentRegistry: Address;
  readonly independent721Deployer: Address;
  readonly independentEditionsDeployer: Address;
  readonly museumVault: Address;
  readonly packageRegistry: Address;
  readonly renderer: Address;
  readonly saleStarter: Address;
  /** `SplitLedger`, recorded as `SplitFactory` in the deployment record. */
  readonly splitLedger: Address;
  readonly statementLog: Address;
  /** `Stream6529`: the curated 1/1 token. */
  readonly stream: Address;
  readonly streamDirectory: Address;
  /** `StreamEditions6529`: the curated editions token. */
  readonly streamEditions: Address;
  readonly streamTerms: Address;
  readonly workDelivery: Address;
  /** `StreamWorkFacts6529`: the permanent record of every work. */
  readonly workFacts: Address;
  readonly workRules: Address;
}

/** What a deployment record of the contracts repository holds, as far as an instance needs it. */
export interface DeploymentRecord {
  readonly chainId: number;
  readonly startBlock: number;
  readonly sourceCommit: string;
  readonly confirmed: boolean;
  readonly delegation: string;
  readonly contracts: Readonly<Record<string, { readonly address: string; readonly block: number; readonly codehash: string }>>;
}

/**
 * An instance for another deployment of the same code as `base`: a local development chain, or
 * a fresh test deployment from the same commit.
 *
 * Addresses, blocks and code hashes come from the deployment record, the JSON the contracts
 * repository writes under `deployments/`. The ABIs, the protocol's strings and the governance
 * table are `base`'s, which is why the record must name the same source commit. The
 * deployment's genesis file, and not the record, holds the network account, a test gate and who
 * held each role at launch, so the caller gives them. `holdersAtGenesis` is empty unless given.
 *
 * For a deployment of other code (a new release of the contracts), generate the instance
 * instead: one entry in `scripts/instances.mjs`.
 *
 * @throws StreamSdkError `INVALID_INPUT` if the record is not confirmed, is built from another
 * commit, or lacks a contract `base` has.
 */
export function instanceFromRecord(
  base: StreamInstance,
  record: DeploymentRecord,
  options: {
    readonly name: string;
    readonly network: Address;
    readonly openGate?: Address | null;
    readonly holdersAtGenesis?: StreamGovernance["holdersAtGenesis"];
    readonly record?: string;
    readonly recordCommit?: string;
  }
): StreamInstance {
  if (!record.confirmed) throw new StreamSdkError("INVALID_INPUT", "The deployment record is not confirmed.");
  if (record.sourceCommit !== base.sourceCommit) {
    throw new StreamSdkError("INVALID_INPUT", `The record is built from ${record.sourceCommit}, not from ${base.sourceCommit}: generate an instance for it instead.`);
  }
  const addressOf = (recordName: string): Address => {
    const entry = record.contracts[recordName];
    if (!entry) throw new StreamSdkError("INVALID_INPUT", `The record has no contract ${recordName}.`);
    return getAddress(entry.address);
  };
  const addresses = Object.fromEntries(Object.entries(base.recordNames).map(([key, recordName]) => [key, addressOf(recordName)])) as unknown as StreamAddresses;
  const contracts = Object.fromEntries(
    Object.entries(base.contracts).map(([recordName, entry]) => {
      const deployed = record.contracts[recordName];
      if (!deployed) throw new StreamSdkError("INVALID_INPUT", `The record has no contract ${recordName}.`);
      return [recordName, { ...entry, address: getAddress(deployed.address), deployedInBlock: deployed.block, codeHash: deployed.codehash }];
    })
  );
  return {
    ...base,
    name: options.name,
    chainId: record.chainId,
    startBlock: BigInt(record.startBlock),
    record: options.record ?? "",
    recordCommit: options.recordCommit ?? "",
    delegation: getAddress(record.delegation),
    network: options.network,
    addresses,
    openGate: options.openGate ?? null,
    contracts,
    governance: {
      ...base.governance,
      holdersAtGenesis: options.holdersAtGenesis ?? [],
      functions: base.governance.functions.map((entry) => ({ ...entry, address: addressOf(entry.contract) })),
      settings: base.governance.settings.map((entry) => ({ ...entry, address: addressOf(entry.contract) })),
    },
  };
}

/** What `defineInstance` is given: where another deployment lives and what its contracts are called. */
export interface InstanceDefinition {
  /** A name of your own for the instance. */
  readonly name: string;
  /** A test network: Sepolia (11155111) or a local development chain (31337). */
  readonly chainId: number;
  /** The first block of the deployment: event scans start here. */
  readonly startBlock: bigint;
  /** The account that governs the deployment. */
  readonly network: Address;
  /** Every address the library uses, under the library's names. */
  readonly addresses: StreamAddresses;
  /** A test-only open gate, if the deployment has one. Default: none. */
  readonly openGate?: Address | null;
  /** The 6529 delegation contract its accounts module reads. Default: `base`'s. */
  readonly delegation?: Address;
  /** The commit of the contracts repository it was built from. Default: `base`'s. */
  readonly sourceCommit?: string;
  /**
   * The strings its contracts were compiled with, where they differ from `base`'s: EIP-712
   * domain names and versions, hash labels, the vault init code hash, the form of the consent
   * tag, the module slots. Every hash and signature depends on them; take them from that
   * deployment's Solidity source, never from memory.
   */
  readonly protocol?: {
    readonly slots?: StreamProtocol["slots"];
    readonly vaultInitCodeHash?: StreamProtocol["vaultInitCodeHash"];
    readonly domainVersions?: Partial<StreamProtocol["domainVersions"]>;
    readonly domainNames?: Partial<StreamProtocol["domainNames"]>;
    readonly labels?: Partial<StreamProtocol["labels"]>;
    readonly independentConsentTag?: StreamProtocol["independentConsentTag"];
  };
  /**
   * Its governance table. Default: `base`'s roles, functions and settings at the new
   * addresses, with no holders at genesis. Give the deployment's own when its roles differ.
   */
  readonly governance?: StreamGovernance;
}

/**
 * An instance for a deployment the library has no generated instance for, defined by hand: its
 * addresses, its start block and, where they differ, the names its contracts were compiled
 * with.
 *
 * Use it when your site also shows an older test deployment, or a deployment of its own. You
 * then need no copy of the library's instance table.
 *
 * The ABIs stay `base`'s. The reads and actions call the deployment with this
 * release's ABIs, so a deployment whose functions or events differ answers some calls with a
 * revert or with nothing. The hashing and signing functions depend only on `protocol`, and
 * work for any deployment whose strings are given correctly. Nothing here is checked against
 * the chain: compare a hash the library computes with one the deployment's own view answers
 * (`PackageRegistry.itemHash`, say) before relying on it.
 *
 * For another deployment of the same code, prefer `instanceFromRecord`; for a new release of
 * the contracts, a generated instance (`scripts/instances.mjs`).
 *
 * @throws StreamSdkError `INVALID_INPUT` for a name that is empty, an address that is zero
 * or malformed, or a chain that is not a test network.
 */
export function defineInstance(base: StreamInstance, definition: InstanceDefinition): StreamInstance {
  const refuse = (message: string): never => {
    throw new StreamSdkError("INVALID_INPUT", message);
  };
  if (definition.name.trim() === "") refuse("The instance needs a name.");
  if (!TEST_CHAINS.has(definition.chainId)) refuse(`Chain ${definition.chainId} is not a test network this release supports.`);
  if (definition.startBlock < 0n) refuse("The start block cannot be negative.");
  const checked = (label: string, value: string): Address => {
    if (!isAddress(value, { strict: false }) || BigInt(value) === 0n) refuse(`${label} is not a contract address: ${value}`);
    return getAddress(value);
  };
  const addresses = Object.fromEntries(
    Object.keys(base.recordNames).map((key) => {
      const value = (definition.addresses as unknown as Record<string, string | undefined>)[key];
      if (value === undefined) refuse(`The definition has no address for ${key}.`);
      return [key, checked(key, value ?? "")];
    })
  ) as unknown as StreamAddresses;
  const sourceCommit = definition.sourceCommit ?? base.sourceCommit;
  const keyOfRecordName = new Map(Object.entries(base.recordNames).map(([key, recordName]) => [recordName, key as keyof StreamAddresses]));
  const addressOf = (recordName: string): Address | null => {
    const key = keyOfRecordName.get(recordName);
    return key ? addresses[key] : null;
  };
  // Only the contracts whose new address is known: the rest of the record is not this deployment's.
  const contracts = Object.fromEntries(
    Object.entries(base.contracts).flatMap(([recordName, entry]) => {
      const address = addressOf(recordName);
      return address ? [[recordName, { ...entry, address, sourceUrl: entry.sourceUrl.replace(base.sourceCommit, sourceCommit), deployedInBlock: 0, codeHash: "" }]] : [];
    })
  );
  const moved = <T extends { readonly contract: string; readonly address: Address }>(entries: readonly T[]): T[] =>
    entries.flatMap((entry) => {
      const address = addressOf(entry.contract);
      return address ? [{ ...entry, address }] : [];
    });
  return {
    ...base,
    name: definition.name,
    chainId: definition.chainId,
    startBlock: definition.startBlock,
    sourceCommit,
    record: "",
    recordCommit: "",
    delegation: definition.delegation ? checked("delegation", definition.delegation) : base.delegation,
    network: checked("network", definition.network),
    addresses,
    openGate: definition.openGate ? checked("openGate", definition.openGate) : null,
    contracts,
    protocol: {
      slots: definition.protocol?.slots ?? base.protocol.slots,
      vaultInitCodeHash: definition.protocol?.vaultInitCodeHash ?? base.protocol.vaultInitCodeHash,
      domainVersions: { ...base.protocol.domainVersions, ...definition.protocol?.domainVersions },
      domainNames: { ...base.protocol.domainNames, ...definition.protocol?.domainNames },
      labels: { ...base.protocol.labels, ...definition.protocol?.labels },
      independentConsentTag: definition.protocol?.independentConsentTag ?? base.protocol.independentConsentTag,
    },
    governance: definition.governance ?? {
      roles: base.governance.roles,
      holdersAtGenesis: [],
      functions: moved(base.governance.functions),
      settings: moved(base.governance.settings),
    },
  };
}

/** The chains this release works on: Sepolia, and the local development chain. */
const TEST_CHAINS: ReadonlySet<number> = new Set([11_155_111, 31_337]);

const checked = new WeakMap<Client, Set<number>>();

/**
 * Checks that `client` is connected to the chain `instance` lives on, and that the chain is a
 * test network.
 *
 * Every read and action in this library calls it first, so a wallet that is on another network
 * gets an error instead of a transaction to an address that means something else there. The
 * answer is remembered only for a client without an account: such a client reads through a
 * fixed RPC. A client with an account can be a browser wallet, which can switch network at any
 * moment, so it is asked every time.
 *
 * @throws UnsupportedChainError when the instance is not on a test network.
 * @throws WrongChainError when the client is on another chain.
 */
export async function assertInstanceChain(client: Client, instance: StreamInstance): Promise<void> {
  if (!TEST_CHAINS.has(instance.chainId)) throw new UnsupportedChainError(instance.chainId);
  const fixed = client.account === undefined;
  if (fixed && checked.get(client)?.has(instance.chainId)) return;
  const actual = await getChainId(client);
  if (actual !== instance.chainId) throw new WrongChainError(instance.chainId, actual);
  if (!fixed) return;
  const seen = checked.get(client) ?? new Set<number>();
  seen.add(instance.chainId);
  checked.set(client, seen);
}
