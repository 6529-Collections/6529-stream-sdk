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

/** A wallet's artist ID, and whether an account exists for it yet. */
export interface ArtistIdRead {
  /** The account's ID, or the ID the wallet's first acceptance or listing will create. */
  readonly artistId: bigint;
  /** False when the wallet has no account yet. */
  readonly exists: boolean;
}

/**
 * The artist ID of a wallet: the account it belongs to, or, with no account yet, the ID a new
 * account gets (the address as a number).
 *
 * Never assume the ID from the address. A wallet consolidated into another account, or an
 * account whose root was replaced, has an ID that is some other wallet's number.
 *
 * Contract: [`Accounts.artistIdOf`](https://github.com/6529-Collections/6529-stream/blob/034b31312eea83222b65489d0dad5913bedafb50/src/identity/Accounts.sol).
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
 * Contract: [`Accounts.artist`, `activeAuthorityOf`, `payoutAddress`, `changeNonce`](https://github.com/6529-Collections/6529-stream/blob/034b31312eea83222b65489d0dad5913bedafb50/src/identity/Accounts.sol).
 */
export async function readAccount(client: Client, instance: StreamInstance, artistId: bigint): Promise<Account | null> {
  await assertInstanceChain(client, instance);
  const base = { address: instance.addresses.accounts, abi: accountsAbi } as const;
  const [identity, frozenUntil] = await readContract(client, { ...base, functionName: "artist", args: [artistId] });
  if (BigInt(identity.root) === 0n) return null;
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
 * Contract: [`Accounts.isWallet`](https://github.com/6529-Collections/6529-stream/blob/034b31312eea83222b65489d0dad5913bedafb50/src/identity/Accounts.sol).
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
 * Contract: [`EnglishAuction.claimable`](https://github.com/6529-Collections/6529-stream/blob/034b31312eea83222b65489d0dad5913bedafb50/src/sales/EnglishAuction.sol),
 * [`UniformEditionAuction.claimable`](https://github.com/6529-Collections/6529-stream/blob/034b31312eea83222b65489d0dad5913bedafb50/src/sales/UniformEditionAuction.sol).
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
