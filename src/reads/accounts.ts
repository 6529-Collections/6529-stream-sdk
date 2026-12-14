// SPDX-License-Identifier: Apache-2.0
import type { Address, Client } from "viem";
import { readContract } from "viem/actions";

import { CURRENCY_ETH } from "../constants.js";
import { accountsAbi } from "../generated/abis/Accounts.js";
import { englishAuctionAbi } from "../generated/abis/EnglishAuction.js";
import { uniformEditionAuctionAbi } from "../generated/abis/UniformEditionAuction.js";
import { newArtistId } from "../hashing/ids.js";
import { assertInstanceChain, type StreamInstance } from "../instance.js";
import type { ArtistIdentity } from "../types.js";
import { orOnRevert } from "./chain.js";

/** A wallet's artist ID, and whether an account exists for it yet. */
export interface ArtistIdRead {
  /** The ID of the account this address is the root of, or the ID a new account for it gets. */
  readonly artistId: bigint;
  /** False when this address is not the root of any account. */
  readonly exists: boolean;
}

/**
 * The artist ID recorded for an address: the account it is (or was) the root of, or, with none,
 * the ID a new account for it gets (the address as a number).
 *
 * This is a lookup by root. A wallet that acts for an account only through consolidation is
 * not a root: it reads as "no account" here, although the contracts accept its signatures for
 * that account. There is no on-chain lookup from such a wallet to its account. When a wallet
 * may be consolidated, take the account's ID from where it is recorded and check it with
 * `readIsWallet`. The ID is recorded in a work's `artistId`, in `PackageRegistry.acceptedAs`
 * and in a token's `artistId()`. An account whose root was replaced keeps its ID, so the old
 * root still reads that ID here: `readIsWallet` says who acts for it now.
 *
 * Contract:
 * [`Accounts.artistIdOf`](https://github.com/6529-Collections/6529-stream/blob/75eb69772d29c743aee15b0f1cc39ea689613da1/src/identity/Accounts.sol).
 */
export async function readArtistId(client: Client, instance: StreamInstance, wallet: Address): Promise<ArtistIdRead> {
  await assertInstanceChain(client, instance);
  const stored = await readContract(client, {
    address: instance.addresses.accounts,
    abi: accountsAbi,
    functionName: "artistIdOf",
    args: [wallet],
  });
  return stored === 0n ? { artistId: newArtistId(wallet), exists: false } : { artistId: stored, exists: true };
}

/**
 * The account a wallet acts for, or null. This is the one place the library answers "whose
 * wallet is this", so that a change in the contracts is a change here only.
 *
 * Today the contracts can only say it for a root (`artistIdOf`). For a wallet that acts for an
 * account through consolidation there is no lookup. The caller names the accounts it could be
 * in `candidates`, for example the artist of the work or contract in question, and each is
 * checked with `isWallet`. Without a candidate that matches, the answer for such a wallet is
 * null, which does not prove it acts for nobody.
 *
 * Contract: [`Accounts.artistIdOf`,
 * `isWallet`](https://github.com/6529-Collections/6529-stream/blob/75eb69772d29c743aee15b0f1cc39ea689613da1/src/identity/Accounts.sol).
 */
export async function readAccountOf(
  client: Client,
  instance: StreamInstance,
  wallet: Address,
  options: { readonly candidates?: readonly bigint[] } = {}
): Promise<{ artistId: bigint; via: "root" | "consolidation" } | null> {
  await assertInstanceChain(client, instance);
  const accounts = { address: instance.addresses.accounts, abi: accountsAbi } as const;
  const asRoot = await readContract(client, { ...accounts, functionName: "artistIdOf", args: [wallet] });
  // A former root still reads its old account: only a wallet the account accepts now counts.
  for (const [artistId, via] of [...(asRoot === 0n ? [] : [[asRoot, "root"] as const]), ...(options.candidates ?? []).map((id) => [id, "consolidation"] as const)]) {
    // `isWallet` answers false for an account it does not know. A revert is a failed read, not a "no".
    const acts = await readContract(client, { ...accounts, functionName: "isWallet", args: [artistId, wallet] });
    if (acts) return { artistId, via: artistId === asRoot ? "root" : via };
  }
  return null;
}

/** An artist account as the chain records it. */
export interface Account {
  readonly artistId: bigint;
  /** The wallet the account's consolidation is read from, the payout address and the profile fields. */
  readonly identity: ArtistIdentity;
  /** The wallet that signs for the account now; zero while a recovery is pending. */
  readonly activeAuthority: Address;
  /** Unix seconds until which the account is frozen, or 0. */
  readonly frozenUntil: number;
  /** Where the account's artist-resolved payments go. */
  readonly payoutAddress: Address;
  /** The nonce the account's next own identity change signs. */
  readonly changeNonce: bigint;
}

/**
 * An account's identity, authority and payout address, or null when no account has this ID.
 *
 * Contract: [`Accounts.artist`, `activeAuthorityOf`, `payoutAddress`,
 * `changeNonce`](https://github.com/6529-Collections/6529-stream/blob/75eb69772d29c743aee15b0f1cc39ea689613da1/src/identity/Accounts.sol).
 */
export async function readAccount(client: Client, instance: StreamInstance, artistId: bigint): Promise<Account | null> {
  await assertInstanceChain(client, instance);
  const base = { address: instance.addresses.accounts, abi: accountsAbi } as const;
  // `Accounts.artist` reverts with UnknownArtist for an ID it does not know. Only that error says so.
  const known = await orOnRevert(readContract(client, { ...base, functionName: "artist", args: [artistId] }), null, "UnknownArtist");
  if (!known) return null;
  const [identity, frozenUntil] = known;
  const [activeAuthority, payoutAddress, changeNonce] = await Promise.all([
    readContract(client, { ...base, functionName: "activeAuthorityOf", args: [artistId] }),
    readContract(client, { ...base, functionName: "payoutAddress", args: [artistId] }),
    readContract(client, { ...base, functionName: "changeNonce", args: [artistId] }),
  ]);
  return { artistId, identity, activeAuthority, frozenUntil, payoutAddress, changeNonce };
}

/**
 * Whether `wallet` acts for the account `artistId` (its root, or a wallet consolidated with it).
 *
 * Contract:
 * [`Accounts.isWallet`](https://github.com/6529-Collections/6529-stream/blob/75eb69772d29c743aee15b0f1cc39ea689613da1/src/identity/Accounts.sol).
 */
export async function readIsWallet(client: Client, instance: StreamInstance, artistId: bigint, wallet: Address): Promise<boolean> {
  await assertInstanceChain(client, instance);
  return readContract(client, {
    address: instance.addresses.accounts,
    abi: accountsAbi,
    functionName: "isWallet",
    args: [artistId, wallet],
  });
}

/** ETH an account can withdraw now from each auction contract. */
export interface Claimable {
  /** Outbid 1/1 bids: withdraw with `claimAuctionCredit`. */
  readonly englishAuction: bigint;
  /** Edition refunds credited on 6529 Stream Editions: withdraw with `claimEditionCredit`. */
  readonly editionAuction: bigint;
  /** Edition refunds credited on Independent Stream editions. */
  readonly independentEditionAuction: bigint;
}

/**
 * The ETH credited to `account` on the three auction contracts: outbid 1/1 bids and edition
 * refunds are credited, never pushed, and wait to be withdrawn.
 *
 * Contract:
 * [`EnglishAuction.claimable`](https://github.com/6529-Collections/6529-stream/blob/75eb69772d29c743aee15b0f1cc39ea689613da1/src/sales/EnglishAuction.sol),
 * [`UniformEditionAuction.claimable`](https://github.com/6529-Collections/6529-stream/blob/75eb69772d29c743aee15b0f1cc39ea689613da1/src/sales/UniformEditionAuction.sol).
 */
export async function readClaimable(client: Client, instance: StreamInstance, account: Address): Promise<Claimable> {
  await assertInstanceChain(client, instance);
  const [englishAuction, editionAuction, independentEditionAuction] = await Promise.all([
    readContract(client, {
      address: instance.addresses.englishAuction,
      abi: englishAuctionAbi,
      functionName: "claimable",
      args: [account],
    }),
    readContract(client, {
      address: instance.addresses.editionAuction,
      abi: uniformEditionAuctionAbi,
      functionName: "claimable",
      args: [account, CURRENCY_ETH],
    }),
    readContract(client, {
      address: instance.addresses.independentEditionAuction,
      abi: uniformEditionAuctionAbi,
      functionName: "claimable",
      args: [account, CURRENCY_ETH],
    }),
  ]);
  return { englishAuction, editionAuction, independentEditionAuction };
}
