// SPDX-License-Identifier: Apache-2.0
import { isAddressEqual, zeroAddress, type Client } from "viem";
import { readContract } from "viem/actions";

import { FlowError } from "../errors.js";
import { accountsAbi } from "../generated/abis/Accounts.js";
import { assertInstanceChain, type StreamInstance } from "../instance.js";
import { chainDeadline } from "../reads/chain.js";
import { identityChangeTypedData, signingDomains, walletProof } from "../signing/messages.js";
import type { ArtistIdentity } from "../types.js";
import { assertReady, send, sign, type Sent, type StreamClients } from "./shared.js";

/** A change to an account that is waiting to take effect. */
export interface PendingIdentityChange {
  /** `"own"`: staged by the account itself. `"replacement"`: the network replaces the root. */
  readonly kind: "own" | "replacement";
  /** The identity after the change. */
  readonly next: ArtistIdentity;
  /** Unix seconds from which anyone can apply it with `executeIdentityChange`. */
  readonly executableAt: number;
  /** When a wallet of the account contested a replacement (Unix seconds), or 0. */
  readonly contestedAt: number;
}

/**
 * The change waiting on an account, or null. An account's own change (new payout address,
 * root or profile) waits 2 days; a replacement of the root by the network waits 14 days and
 * can be contested by the account.
 *
 * Contract:
 * [`Accounts.pendingChange`](https://github.com/6529-Collections/6529-stream/blob/75eb69772d29c743aee15b0f1cc39ea689613da1/src/identity/Accounts.sol).
 */
export async function readPendingChange(client: Client, instance: StreamInstance, artistId: bigint): Promise<PendingIdentityChange | null> {
  await assertInstanceChain(client, instance);
  // The module answers kind 0 for an account with no pending change, and for one it does not
  // know. A revert is a failed read, not "no change".
  const pending = await readContract(client, { address: instance.addresses.accounts, abi: accountsAbi, functionName: "pendingChange", args: [artistId] });
  if (pending.kind === 0) return null;
  return { kind: pending.kind === 1 ? "own" : "replacement", next: pending.next, executableAt: pending.executableAt, contestedAt: pending.contestedAt };
}

/**
 * Stages an account's own change: a new payout address, root or profile. A wallet of the
 * account signs it (`IdentityChange`) and anyone relays it; here the connected wallet does
 * both.
 *
 * It takes effect when someone calls `executeIdentityChange` at least 2 days later.
 *
 * `next` is the whole identity after the change: root, payout address and the two profile
 * fields. All four are signed, so all four come from the caller: read the current ones with
 * `readAccount`, show them, and pass them back with what changes. If this function filled the
 * unchanged fields in from an RPC, a wrong answer could redirect the account's payouts inside a
 * signature for something else. A new root must already be a wallet of the account, and a
 * payout address must be one the network allows (`Accounts.isPayoutAllowed`).
 *
 * Contract:
 * [`Accounts.stageChange`](https://github.com/6529-Collections/6529-stream/blob/75eb69772d29c743aee15b0f1cc39ea689613da1/src/identity/Accounts.sol);
 * message `IdentityChange` (`identityChangeTypedData`) at the account's `changeNonce`.
 */
export async function stageIdentityChange(
  clients: StreamClients,
  instance: StreamInstance,
  args: { readonly artistId: bigint; readonly next: ArtistIdentity; readonly lifetimeSeconds?: number }
): Promise<Sent & { next: ArtistIdentity }> {
  const account = await assertReady(clients, instance);
  const accounts = { address: instance.addresses.accounts, abi: accountsAbi } as const;
  // The nonce is the account's counter: a wrong one makes the change fail, it cannot change what is signed for.
  const nonce = await readContract(clients.public, { ...accounts, functionName: "changeNonce", args: [args.artistId] });
  const next: ArtistIdentity = { root: args.next.root, payout: args.next.payout, profileId: args.next.profileId, profileDocHash: args.next.profileDocHash };
  if (isAddressEqual(next.payout, zeroAddress) || isAddressEqual(next.root, zeroAddress)) {
    throw new FlowError("INVALID_INPUT", "An account's root and payout address are never zero.");
  }
  const deadline = await chainDeadline(clients.public, args.lifetimeSeconds ?? 3_600);
  const signature = await sign(clients, identityChangeTypedData(signingDomains(instance).accounts, { artistId: args.artistId, next, nonce, deadline }));
  const sent = await send(clients, instance, {
    ...accounts,
    functionName: "stageChange",
    args: [args.artistId, next, deadline, walletProof(account, signature)],
  });
  return { ...sent, next };
}

/**
 * Applies an account's due change. Anyone can, from `readPendingChange(...).executableAt`.
 *
 * Contract:
 * [`Accounts.executeChange`](https://github.com/6529-Collections/6529-stream/blob/75eb69772d29c743aee15b0f1cc39ea689613da1/src/identity/Accounts.sol).
 */
export async function executeIdentityChange(clients: StreamClients, instance: StreamInstance, artistId: bigint): Promise<Sent> {
  return send(clients, instance, { address: instance.addresses.accounts, abi: accountsAbi, functionName: "executeChange", args: [artistId] });
}

/**
 * A wallet of the account cancels the account's own pending change, or contests a pending
 * replacement of its root by the network.
 *
 * Contract:
 * [`Accounts.cancelChange`](https://github.com/6529-Collections/6529-stream/blob/75eb69772d29c743aee15b0f1cc39ea689613da1/src/identity/Accounts.sol).
 */
export async function cancelIdentityChange(clients: StreamClients, instance: StreamInstance, artistId: bigint): Promise<Sent> {
  return send(clients, instance, { address: instance.addresses.accounts, abi: accountsAbi, functionName: "cancelChange", args: [artistId] });
}
