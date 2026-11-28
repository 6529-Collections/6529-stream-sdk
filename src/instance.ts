// SPDX-License-Identifier: Apache-2.0
import type { Address, Client } from "viem";
import { getChainId } from "viem/actions";

import { UnsupportedChainError, WrongChainError } from "./errors.js";
import { sepoliaR9 as generatedSepoliaR9 } from "./generated/sepoliaR9.js";

/** One deployment of the 6529 Stream contracts, as its deployment record states it. */
export interface StreamInstance {
  /** The instance's name in the contracts repository, for example `sepolia-r9`. */
  readonly name: string;
  readonly chainId: number;
  /** The first block of the deployment: scan events from here. */
  readonly startBlock: bigint;
  /** The commit of 6529-stream the instance was built from. The ABIs here are that commit's. */
  readonly sourceCommit: string;
  /** The deployment record in 6529-stream, and the commit it was read at. */
  readonly record: string;
  readonly recordCommit: string;
  readonly addresses: StreamAddresses;
  /**
   * The test-only open gate (`SepoliaOpenGate`), or null. With the gate open, nothing is
   * curated: every package anyone submits is approved. It exists on test instances only.
   */
  readonly openGate: Address | null;
  /** The protocol's own strings as this instance's contracts were built with them. */
  readonly protocol: StreamProtocol;
}

/**
 * The strings a deployment's contracts were compiled with: the EIP-712 domain names and the
 * labels that start each hash. They belong to an instance, not to the library: a later
 * deployment may be built from source that spells them differently, and then every hash and
 * every signature differs. They are generated from the Solidity source at the instance's
 * `sourceCommit` and never typed here.
 */
export interface StreamProtocol {
  /** The EIP-712 domain version of every signing contract. */
  readonly domainVersion: string;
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
    /** Starts every Independent Stream collaborator consent (encoded as a string, not hashed first). */
    readonly independentConsent: string;
  };
}

export interface StreamAddresses {
  readonly accounts: Address;
  readonly contentStore: Address;
  readonly curationVerifier: Address;
  readonly economics: Address;
  /** The English auction: the first sale of every 1/1. */
  readonly englishAuction: Address;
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

/**
 * Sepolia r9: the current test instance (28 November 2026), with an open gate.
 * Generated from `deployments/11155111/core-1795840548.json` in 6529-stream.
 */
export const sepoliaR9: StreamInstance = generatedSepoliaR9;

/** The chains this release works on: Sepolia, and the local development chain. */
const TEST_CHAINS: ReadonlySet<number> = new Set([11_155_111, 31_337]);

const checked = new WeakMap<Client, Set<number>>();

/**
 * Checks that `client` is connected to the chain `instance` lives on, and that the chain is a
 * test network. Every read and action in this library calls it first, so a wallet that is on
 * another network gets an error instead of a transaction to an address that means something
 * else there. The answer is remembered only for a client without an account: such a client
 * reads through a fixed RPC. A client with an account may be a browser wallet, which can
 * switch network at any moment, so it is asked every time.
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
