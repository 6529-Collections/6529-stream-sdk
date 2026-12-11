// SPDX-License-Identifier: Apache-2.0
import { isAddressEqual, parseEventLogs, type Address, type Hex } from "viem";
import { readContract } from "viem/actions";

import { CURRENCY_ETH, ZERO_HASH } from "../constants.js";
import { FlowError } from "../errors.js";
import { claimRouterAbi } from "../generated/abis/ClaimRouter.js";
import { governedVaultAbi } from "../generated/abis/GovernedVault.js";
import { revenueEscrowAbi } from "../generated/abis/RevenueEscrow.js";
import { splitLedgerAbi } from "../generated/abis/SplitLedger.js";
import { vaultAddress } from "../hashing/vault.js";
import type { StreamInstance } from "../instance.js";
import { chainDeadline } from "../reads/chain.js";
import { releaseAuthorizationTypedData, replacementAcceptanceTypedData, signingDomains, type ReleaseAuthorization } from "../signing/messages.js";
import type { ArtistIdentity, Payee } from "../types.js";
import { assertReady, send, sign, type Sent, type StreamClients } from "./shared.js";

/**
 * Pays out everything the escrow holds for `wallet` to that wallet. Anyone can call it; the
 * money can only go to the wallet it was credited to.
 *
 * Contract:
 * [`RevenueEscrow.flush`](https://github.com/6529-Collections/6529-stream/blob/75eb69772d29c743aee15b0f1cc39ea689613da1/src/economics/RevenueEscrow.sol).
 *
 * @returns the transaction and the amount paid.
 */
export async function flushEscrow(
  clients: StreamClients,
  instance: StreamInstance,
  args: { readonly wallet: Address; readonly asset?: Address }
): Promise<Sent & { amount: bigint }> {
  const sent = await send(clients, instance, {
    address: instance.addresses.revenueEscrow,
    abi: revenueEscrowAbi,
    functionName: "flush",
    args: [args.wallet, args.asset ?? CURRENCY_ETH],
  });
  const flushed = parseEventLogs({ abi: revenueEscrowAbi, logs: sent.receipt.logs, eventName: "Flushed" }).filter((log) =>
    isAddressEqual(log.address, instance.addresses.revenueEscrow)
  );
  return { ...sent, amount: flushed.reduce((sum, log) => sum + log.args.amount, 0n) };
}

/**
 * Moves the part of an account's escrow credit that has waited the unclaimed period to the
 * network's fee vault. Anyone can call it, and it reverts while no part has waited long
 * enough (`readEscrow(...).expirableNow` says how much has).
 *
 * Contract:
 * [`RevenueEscrow.expire`](https://github.com/6529-Collections/6529-stream/blob/75eb69772d29c743aee15b0f1cc39ea689613da1/src/economics/RevenueEscrow.sol).
 */
export async function expireEscrow(clients: StreamClients, instance: StreamInstance, args: { readonly wallet: Address; readonly asset?: Address }): Promise<Sent> {
  return send(clients, instance, {
    address: instance.addresses.revenueEscrow,
    abi: revenueEscrowAbi,
    functionName: "expire",
    args: [args.wallet, args.asset ?? CURRENCY_ETH],
  });
}

/**
 * Forwards what a network vault holds to its destination. Anyone can call it; the vault can
 * send nowhere else. `amount` is in wei (or the asset's smallest unit).
 *
 * Contract:
 * [`GovernedVault.forward`](https://github.com/6529-Collections/6529-stream/blob/75eb69772d29c743aee15b0f1cc39ea689613da1/src/economics/GovernedVault.sol).
 */
export async function forwardVault(
  clients: StreamClients,
  instance: StreamInstance,
  args: { readonly vault: "fee" | "museum"; readonly amount: bigint; readonly asset?: Address }
): Promise<Sent> {
  return send(clients, instance, {
    address: args.vault === "fee" ? instance.addresses.feeVault : instance.addresses.museumVault,
    abi: governedVaultAbi,
    functionName: "forward",
    args: [args.asset ?? CURRENCY_ETH, args.amount],
  });
}

/** One claim of a batch: a vault's payee list and the payee's position in it. */
export interface VaultClaim {
  readonly payees: readonly Payee[];
  readonly index: number;
  readonly asset?: Address;
}

/**
 * Pays out several fixed-address payees of several vaults in one transaction. Anyone can call
 * it.
 *
 * Only payees named by a fixed address can be paid this way (a payee named by artist ID must
 * call `releaseFromVault` from its payout address, or sign with `signReleaseAuthorization`).
 * With `continueOnFailure` an item that fails is skipped and reported as zero; without it one
 * failure reverts the batch.
 *
 * Contract:
 * [`ClaimRouter.claim`](https://github.com/6529-Collections/6529-stream/blob/75eb69772d29c743aee15b0f1cc39ea689613da1/src/economics/ClaimRouter.sol).
 */
export async function claimMany(
  clients: StreamClients,
  instance: StreamInstance,
  args: { readonly claims: readonly VaultClaim[]; readonly continueOnFailure?: boolean }
): Promise<Sent> {
  if (args.claims.some((claim) => claim.payees[claim.index]?.artistId !== 0n)) {
    throw new FlowError("INVALID_INPUT", "A batch claim pays only payees named by a fixed address.");
  }
  return send(clients, instance, {
    address: instance.addresses.claimRouter,
    abi: claimRouterAbi,
    functionName: "claim",
    args: [args.claims.map((claim) => ({ payees: claim.payees, salt: ZERO_HASH, asset: claim.asset ?? CURRENCY_ETH, payee: BigInt(claim.index) })), args.continueOnFailure ?? false],
  });
}

/** A payee's signed permission for someone else to send its share to a recipient. */
export interface SignedRelease {
  readonly authorization: ReleaseAuthorization;
  /** The payee's signature (65 bytes; not a wallet proof). */
  readonly signature: Hex;
  readonly payees: readonly Payee[];
}

/**
 * A payee signs a permission to release its share of a vault to `recipient`, for anyone to
 * send (`releaseSigned`). The connected wallet must be the payee's own address: the payout
 * address of its account, or the fixed address.
 *
 * Every field of the signed message comes from the caller or is computed here. The vault
 * address is derived locally from the payee list (`vaultAddress`) and never read from an RPC.
 * The caller states the amount, `"all"` included. Only the deadline rests on the chain's clock
 * (`chainDeadline`). The result carries the message, so a page can show the vault, recipient
 * and amount before the wallet is asked.
 *
 * Contract: message `ReleaseAuthorization` (`releaseAuthorizationTypedData`), checked by
 * [`SplitLedger.releaseWithAuthorization`](https://github.com/6529-Collections/6529-stream/blob/75eb69772d29c743aee15b0f1cc39ea689613da1/src/economics/SplitLedger.sol).
 */
export async function signReleaseAuthorization(
  clients: StreamClients,
  instance: StreamInstance,
  args: {
    readonly payees: readonly Payee[];
    readonly index: number;
    readonly recipient: Address;
    readonly nonce: bigint;
    /** The exact amount, or `"all"` for everything releasable when the release is sent. */
    readonly amount: bigint | "all";
    readonly asset?: Address;
    readonly lifetimeSeconds?: number;
  }
): Promise<SignedRelease> {
  const account = await assertReady(clients, instance);
  const ledger = { address: instance.addresses.splitLedger, abi: splitLedgerAbi } as const;
  const wallet = vaultAddress(instance, args.payees);
  // Only a courtesy check: a used nonce makes the release fail, it cannot change what is signed.
  const used = await readContract(clients.public, { ...ledger, functionName: "nonceUsed", args: [account, args.nonce] });
  if (used) throw new FlowError("INVALID_INPUT", `Nonce ${args.nonce} was used already by ${account}.`);
  const authorization: ReleaseAuthorization = {
    wallet,
    asset: args.asset ?? CURRENCY_ETH,
    payee: BigInt(args.index),
    account,
    recipient: args.recipient,
    amount: args.amount === "all" ? 2n ** 256n - 1n : args.amount,
    nonce: args.nonce,
    deadline: await chainDeadline(clients.public, args.lifetimeSeconds ?? 3_600),
  };
  const signature = await sign(clients, releaseAuthorizationTypedData(signingDomains(instance).splitLedger, authorization));
  return { authorization, signature, payees: args.payees };
}

/**
 * Sends a release a payee signed (`signReleaseAuthorization`). Anyone can; the money goes to
 * the recipient the payee named.
 *
 * Contract:
 * [`SplitLedger.releaseWithAuthorization`](https://github.com/6529-Collections/6529-stream/blob/75eb69772d29c743aee15b0f1cc39ea689613da1/src/economics/SplitLedger.sol).
 */
export async function releaseSigned(clients: StreamClients, instance: StreamInstance, release: SignedRelease): Promise<Sent> {
  return send(clients, instance, {
    address: instance.addresses.splitLedger,
    abi: splitLedgerAbi,
    functionName: "releaseWithAuthorization",
    args: [release.payees, ZERO_HASH, release.authorization, release.signature],
  });
}

/**
 * The new root of an account signs its acceptance of a replacement of the root by the network.
 *
 * The network stages the replacement with this proof; it takes effect after its notice period
 * unless a wallet of the account contests it (`cancelIdentityChange`).
 *
 * Contract: message `ReplacementAcceptance` (`replacementAcceptanceTypedData`), checked by
 * [`Accounts.stageReplacement`](https://github.com/6529-Collections/6529-stream/blob/75eb69772d29c743aee15b0f1cc39ea689613da1/src/identity/Accounts.sol).
 *
 * @returns the deadline signed and the new root's signature, as `stageReplacement` takes them.
 */
export async function signReplacementAcceptance(
  clients: StreamClients,
  instance: StreamInstance,
  args: { readonly artistId: bigint; readonly next: ArtistIdentity; readonly evidenceHash: Hex; readonly lifetimeSeconds?: number }
): Promise<{ deadline: bigint; signature: Hex }> {
  const account = await assertReady(clients, instance);
  if (!isAddressEqual(account, args.next.root)) {
    throw new FlowError("INVALID_INPUT", "The acceptance is signed by the new root itself.");
  }
  const deadline = await chainDeadline(clients.public, args.lifetimeSeconds ?? 30 * 86_400);
  const signature = await sign(
    clients,
    replacementAcceptanceTypedData(signingDomains(instance).accounts, { artistId: args.artistId, next: args.next, evidenceHash: args.evidenceHash, deadline })
  );
  return { deadline, signature };
}
