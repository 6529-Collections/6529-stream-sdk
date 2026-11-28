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
  /** The commit of 6529-works the instance was built from. The ABIs here are that commit's. */
  readonly sourceCommit: string;
  /** The deployment record in 6529-works, and the commit it was read at. */
  readonly record: string;
  readonly recordCommit: string;
  readonly addresses: StreamAddresses;
  /**
   * The test-only open gate (`SepoliaOpenGate`), or null. With the gate open, nothing is
   * curated: every package anyone submits is approved. It exists on test instances only.
   */
  readonly openGate: Address | null;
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
 * Generated from `deployments/11155111/core-1795840548.json` in 6529-works.
 */
export const sepoliaR9: StreamInstance = generatedSepoliaR9;

/** The chains this release works on: Sepolia, and the local development chain. */
const TEST_CHAINS: ReadonlySet<number> = new Set([11_155_111, 31_337]);

const checked = new WeakMap<Client, Set<number>>();

/**
 * Checks that `client` is connected to the chain `instance` lives on, and that the chain is a
 * test network. Every read and action in this library calls it first, so a wallet that is on
 * another network gets an error instead of a transaction to an address that means something
 * else there. The answer is remembered per client and chain.
 *
 * @throws UnsupportedChainError when the instance is not on a test network.
 * @throws WrongChainError when the client is on another chain.
 */
export async function assertInstanceChain(client: Client, instance: StreamInstance): Promise<void> {
  if (!TEST_CHAINS.has(instance.chainId)) throw new UnsupportedChainError(instance.chainId);
  if (checked.get(client)?.has(instance.chainId)) return;
  const actual = await getChainId(client);
  if (actual !== instance.chainId) throw new WrongChainError(instance.chainId, actual);
  const seen = checked.get(client) ?? new Set<number>();
  seen.add(instance.chainId);
  checked.set(client, seen);
}
