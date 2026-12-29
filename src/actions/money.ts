// SPDX-License-Identifier: Apache-2.0
import { decodeErrorResult, isAddressEqual, maxUint256, parseEventLogs, type Address, type Hex } from "viem";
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
import { releasing } from "./releases.js";
import { assertReady, send, sign, type Sent, type StreamClients } from "./shared.js";

/**
 * Pays out everything the escrow holds for `wallet` to that wallet. Anyone can call it; the
 * money can only go to the wallet it was credited to.
 *
 * Contract:
 * [`RevenueEscrow.flush`](https://github.com/6529-Collections/6529-stream/blob/83b9ac91545f678439ea8d25f875c5c0e4d6936e/src/economics/RevenueEscrow.sol).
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
 * [`RevenueEscrow.expire`](https://github.com/6529-Collections/6529-stream/blob/83b9ac91545f678439ea8d25f875c5c0e4d6936e/src/economics/RevenueEscrow.sol).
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
 * [`GovernedVault.forward`](https://github.com/6529-Collections/6529-stream/blob/83b9ac91545f678439ea8d25f875c5c0e4d6936e/src/economics/GovernedVault.sol).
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

/** One item of a batch claim that the router skipped (`continueOnFailure`). */
export interface FailedClaim {
  /** The item's position in `claims`. */
  readonly index: number;
  /** The vault the item names. */
  readonly wallet: Address;
  readonly asset: Address;
  /** The payee's position in the vault's payee list. */
  readonly payee: number;
  /** What the ledger's call reverted with, cut by the router to its first 256 bytes. */
  readonly reason: Hex;
  /** The name of the ledger's or the router's error in `reason` (`NothingToRelease`, ...), or null when it is none of theirs. */
  readonly contractError: string | null;
}

/** The name of the error `reason` encodes, when it is one of the ledger's or the router's. */
function claimErrorName(reason: Hex): string | null {
  try {
    return decodeErrorResult({ abi: [...splitLedgerAbi, ...claimRouterAbi], data: reason }).errorName;
  } catch {
    return null;
  }
}

/**
 * Pays out several fixed-address payees of several vaults in one transaction. Anyone can call
 * it.
 *
 * Only payees named by a fixed address can be paid this way (a payee named by creator ID must
 * call `releaseFromVault` from its payout address, or sign with `signReleaseAuthorization`).
 * With `continueOnFailure` an item that fails is skipped; without it one failure reverts the
 * batch.
 *
 * The router creates no vault. An item of a vault nobody has created fails with
 * `WalletNotDeployed`: create the vault first (`createVault`).
 *
 * A mined batch can have paid only some of its items, so the result is read from the receipt's
 * events, item by item. The ledger emits `Released` for an item that was paid, and the router
 * emits `ClaimFailed` for one that was skipped.
 *
 * Contract:
 * [`ClaimRouter.claim`](https://github.com/6529-Collections/6529-stream/blob/83b9ac91545f678439ea8d25f875c5c0e4d6936e/src/economics/ClaimRouter.sol).
 *
 * @returns the transaction; `amounts`, what each item paid its payee, in the order of `claims`
 * and 0 for a skipped item; and `failed`, the skipped items with the ledger's reason.
 * @throws FlowError `MISSING_EVENT` when the receipt has neither event for an item.
 */
export async function claimMany(
  clients: StreamClients,
  instance: StreamInstance,
  args: { readonly claims: readonly VaultClaim[]; readonly continueOnFailure?: boolean }
): Promise<Sent & { amounts: bigint[]; failed: FailedClaim[] }> {
  if (args.claims.some((claim) => claim.payees[claim.index]?.artistId !== 0n)) {
    throw new FlowError("INVALID_INPUT", "A batch claim pays only payees named by a fixed address.");
  }
  const items = args.claims.map((claim) => ({ wallet: vaultAddress(instance, claim.payees), asset: claim.asset ?? CURRENCY_ETH, payee: claim.index }));
  const sent = await send(clients, instance, {
    address: instance.addresses.claimRouter,
    abi: claimRouterAbi,
    functionName: "claim",
    args: [args.claims.map((claim) => ({ payees: claim.payees, salt: ZERO_HASH, asset: claim.asset ?? CURRENCY_ETH, payee: BigInt(claim.index) })), args.continueOnFailure ?? false],
  });
  const skipped = parseEventLogs({ abi: claimRouterAbi, logs: sent.receipt.logs, eventName: "ClaimFailed" }).filter((log) => isAddressEqual(log.address, instance.addresses.claimRouter));
  // The ledger's releases in the order they happened. The router runs the items in order, so an
  // item's release is the first one for its vault, asset and payee after the release of the
  // paid item before it.
  //
  // A release pays the network's share of its vault along and emits that event directly after
  // its own. It is the amount of no item. The item directly after cannot be paid for that
  // payee: the network was paid everything it was due, and no call that funds the vault runs
  // before that item. For every later paid item the event lies before the search starts.
  const releases = parseEventLogs({ abi: splitLedgerAbi, logs: sent.receipt.logs, eventName: "Released" }).filter((log) => isAddressEqual(log.address, instance.addresses.splitLedger));
  let from = 0;
  const amounts: bigint[] = [];
  const failed: FailedClaim[] = [];
  for (const [index, item] of items.entries()) {
    const failure = skipped.find((log) => log.args.index === BigInt(index));
    if (failure) {
      amounts.push(0n);
      failed.push({ index, ...item, reason: failure.args.reason, contractError: claimErrorName(failure.args.reason) });
      continue;
    }
    const at = releases.findIndex(
      (log, position) => position >= from && isAddressEqual(log.args.wallet, item.wallet) && isAddressEqual(log.args.asset, item.asset) && log.args.payee === BigInt(item.payee)
    );
    const release = releases[at];
    if (!release) throw new FlowError("MISSING_EVENT", `Transaction ${sent.hash} emitted neither Released nor ClaimFailed for item ${index} of the batch.`);
    from = at + 1;
    amounts.push(release.args.amount);
  }
  return { ...sent, amounts, failed };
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
 * The ledger reads the largest `uint256` as "everything releasable", so that number is refused
 * as an exact amount: a page that shows a figure signs that figure, and `"all"` is asked for
 * by name. `releaseAuthorizationTypedData` builds the message from any amount, as the contract
 * hashes it.
 *
 * Contract: message `ReleaseAuthorization` (`releaseAuthorizationTypedData`), checked by
 * [`SplitLedger.releaseWithAuthorization`](https://github.com/6529-Collections/6529-stream/blob/83b9ac91545f678439ea8d25f875c5c0e4d6936e/src/economics/SplitLedger.sol).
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
  if (args.amount === maxUint256) {
    throw new FlowError("INVALID_INPUT", `The amount ${args.amount} is the value the ledger reads as everything releasable. Pass "all" to sign for that.`);
  }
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
    amount: args.amount === "all" ? maxUint256 : args.amount,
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
 * A vault nobody has created yet is created first, in a transaction of its own
 * (`createVault`), as `releaseFromVault` does.
 *
 * Contract:
 * [`SplitLedger.releaseWithAuthorization`](https://github.com/6529-Collections/6529-stream/blob/83b9ac91545f678439ea8d25f875c5c0e4d6936e/src/economics/SplitLedger.sol).
 *
 * @returns the transaction, and `vaultCreated`: the transaction that created the vault first,
 * or null.
 * @throws IncompleteActionError when the release fails after the vault's creation was mined.
 */
export async function releaseSigned(clients: StreamClients, instance: StreamInstance, release: SignedRelease): Promise<Sent & { vaultCreated: Sent | null }> {
  const { sent, vaultCreated } = await releasing(clients, instance, { action: "releaseSigned", step: "releaseWithAuthorization", payees: release.payees }, () =>
    send(clients, instance, {
      address: instance.addresses.splitLedger,
      abi: splitLedgerAbi,
      functionName: "releaseWithAuthorization",
      args: [release.payees, ZERO_HASH, release.authorization, release.signature],
    })
  );
  return { ...sent, vaultCreated };
}

/**
 * The new root of an account signs its acceptance of a replacement of the root by the network.
 *
 * The network stages the replacement with this proof; it takes effect after its notice period
 * unless a wallet of the account contests it (`cancelIdentityChange`).
 *
 * Contract: message `ReplacementAcceptance` (`replacementAcceptanceTypedData`), checked by
 * [`Accounts.stageReplacement`](https://github.com/6529-Collections/6529-stream/blob/83b9ac91545f678439ea8d25f875c5c0e4d6936e/src/identity/Accounts.sol).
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
