// SPDX-License-Identifier: Apache-2.0
import { isAddressEqual, parseEventLogs, type Address } from "viem";
import { readContract } from "viem/actions";

import { CURRENCY_ETH, ZERO_HASH } from "../constants.js";
import { FlowError } from "../errors.js";
import { accountsAbi } from "../generated/abis/Accounts.js";
import { splitLedgerAbi } from "../generated/abis/SplitLedger.js";
import { stream6529Abi } from "../generated/abis/Stream6529.js";
import { vaultAddress } from "../hashing/vault.js";
import { assertInstanceChain, type StreamInstance } from "../instance.js";
import { readEarlierRoyaltyVaults, readRoyaltyVault, type RoyaltyVault } from "../reads/vault.js";
import type { Payee } from "../types.js";
import { releasing } from "./releases.js";
import { accountOf, assertReady, send, type Sent, type StreamClients } from "./shared.js";

/** Which payee of which vault: the vault's payee list and the payee's position in it. */
export interface VaultRelease {
  /** The vault's payees, exactly as the item lists them (`readWorkItem(...).item.payees`). */
  readonly payees: readonly Payee[];
  /** The payee's index in `payees`. */
  readonly index: number;
  /** The asset to release. Default: ETH. */
  readonly asset?: Address;
}

/**
 * Refuses, with the reason, a release the ledger would refuse: for a payee named by creator ID
 * the caller must be the account's payout address (the creator's other wallets cannot), and a
 * release to another recipient must come from the payee itself.
 */
async function assertPayee(clients: StreamClients, instance: StreamInstance, args: VaultRelease, toRecipient: boolean): Promise<void> {
  const payee = args.payees[args.index];
  if (!payee) throw new FlowError("INVALID_INPUT", `The vault has no payee ${args.index}.`);
  const caller = accountOf(clients);
  if (payee.artistId === 0n) {
    if (toRecipient && !isAddressEqual(caller, payee.account)) {
      throw new FlowError("INVALID_INPUT", `Only ${payee.account}, the payee, can send its share to another address.`);
    }
    return;
  }
  const payout = await readContract(clients.public, { address: instance.addresses.accounts, abi: accountsAbi, functionName: "payoutAddress", args: [payee.artistId] });
  if (!isAddressEqual(caller, payout)) {
    throw new FlowError(
      "INVALID_INPUT",
      `Only the account's payout address ${payout} can take this share out. From another wallet, have the payout address sign with signReleaseAuthorization and send it with releaseSigned.`
    );
  }
}

function amountOf(sent: Sent, instance: StreamInstance, index: number): bigint {
  return parseEventLogs({ abi: splitLedgerAbi, logs: sent.receipt.logs, eventName: "Released" })
    .filter((log) => isAddressEqual(log.address, instance.addresses.splitLedger) && log.args.payee === BigInt(index))
    .reduce((sum, log) => sum + log.args.amount, 0n);
}

/** A release that was mined: its transaction, the amount paid, and the vault's creation if the release needed one. */
export type VaultReleased = Sent & {
  /** The amount paid, in the asset's smallest unit. */
  readonly amount: bigint;
  /**
   * The `createWallet` transaction sent before the release, for a vault nobody had created
   * (`createVault`). Null when none was sent. If another transaction created the vault in the
   * same moment, this one changed nothing and is named all the same: it was mined.
   */
  readonly vaultCreated: Sent | null;
};

/**
 * Creates a vault (split wallet) nobody has created yet, so that what its address holds can be
 * released. Anyone can send it, and nothing is sent for a vault that exists.
 *
 * `SaleStarter.start` creates a work's seller vault and its royalty vault. A sale started on
 * the auction itself (`startCuratedSale` with `firstBid`) creates neither. The proceeds and
 * the royalties are still paid to the two addresses and wait there, and the ledger refuses to
 * release them (`WalletNotDeployed`) until the vault is created. The release actions create
 * it first, so this action is for a site that wants the step on its own.
 *
 * `payees` is the vault's payee list: a work's seller vault has its item's payees
 * (`readWorkItem(...).item.payees`), and its royalty vault the payees `readRoyaltyVault`
 * answers. `readSplit(...).created` says whether a vault exists.
 *
 * Contract: [`SplitLedger.createWallet`,
 * `isWallet`](https://github.com/6529-Collections/6529-stream/blob/83b9ac91545f678439ea8d25f875c5c0e4d6936e/src/economics/SplitLedger.sol),
 * with salt zero.
 *
 * @returns the vault's address and the transaction, null when the vault existed already.
 */
export async function createVault(clients: StreamClients, instance: StreamInstance, args: { readonly payees: readonly Payee[] }): Promise<{ vault: Address; sent: Sent | null }> {
  await assertReady(clients, instance);
  const ledger = { address: instance.addresses.splitLedger, abi: splitLedgerAbi } as const;
  const vault = vaultAddress(instance, args.payees);
  if (await readContract(clients.public, { ...ledger, functionName: "isWallet", args: [vault] })) return { vault, sent: null };
  return { vault, sent: await send(clients, instance, { ...ledger, functionName: "createWallet", args: [args.payees, ZERO_HASH] }) };
}

/**
 * Pays a payee its share of what a vault holds. Sale proceeds are held in a work's seller
 * vault until each payee takes its part; royalties arrive there through the royalty vault
 * (`collectRoyalties`).
 *
 * The money goes to the payee: a creator account's payout address, or the fixed address. For a
 * payee named by creator ID the call must come from that account's payout address; a payee
 * named by a fixed address can be paid out by anyone.
 *
 * A vault nobody has created yet is created first, in a transaction of its own
 * (`createVault`): the ledger releases only from a vault it has created. A release the ledger
 * would refuse for another reason creates nothing.
 *
 * Contract: [`SplitLedger.release`](https://github.com/6529-Collections/6529-stream/blob/83b9ac91545f678439ea8d25f875c5c0e4d6936e/src/economics/SplitLedger.sol)
 * with salt zero, as a work's seller vault is derived. `readSplit` shows what is releasable.
 *
 * @returns the transaction, the amount paid in the asset's smallest unit, and `vaultCreated`:
 * the transaction that created the vault first, or null.
 * @throws IncompleteActionError when the release fails after the vault's creation was mined.
 */
export async function releaseFromVault(clients: StreamClients, instance: StreamInstance, args: VaultRelease): Promise<VaultReleased> {
  await assertPayee(clients, instance, args, false);
  const { sent, vaultCreated } = await releasing(clients, instance, { action: "releaseFromVault", step: "release", payees: args.payees }, () =>
    send(clients, instance, {
      address: instance.addresses.splitLedger,
      abi: splitLedgerAbi,
      functionName: "release",
      args: [args.payees, ZERO_HASH, args.asset ?? CURRENCY_ETH, BigInt(args.index)],
    })
  );
  return { ...sent, amount: amountOf(sent, instance, args.index), vaultCreated };
}

/**
 * As `releaseFromVault`, but the payee sends its share to `recipient` instead of its own
 * address. Only the payee itself can: the account's payout address, or the fixed address.
 *
 * Contract: [`SplitLedger.releaseTo`](https://github.com/6529-Collections/6529-stream/blob/83b9ac91545f678439ea8d25f875c5c0e4d6936e/src/economics/SplitLedger.sol).
 */
export async function releaseFromVaultTo(
  clients: StreamClients,
  instance: StreamInstance,
  args: VaultRelease & { readonly recipient: Address }
): Promise<VaultReleased> {
  await assertPayee(clients, instance, args, true);
  const { sent, vaultCreated } = await releasing(clients, instance, { action: "releaseFromVaultTo", step: "releaseTo", payees: args.payees }, () =>
    send(clients, instance, {
      address: instance.addresses.splitLedger,
      abi: splitLedgerAbi,
      functionName: "releaseTo",
      args: [args.payees, ZERO_HASH, args.asset ?? CURRENCY_ETH, BigInt(args.index), args.recipient],
    })
  );
  return { ...sent, amount: amountOf(sent, instance, args.index), vaultCreated };
}

/**
 * Moves a work's royalties on from its royalty vault to its seller vault.
 *
 * Royalties from marketplaces are paid to the royalty vault, which splits them between the
 * network and the work's seller vault; this pays out the seller vault's part (and the
 * network's with it). Anyone can call it. The work's payees then take their shares with
 * `releaseFromVault`.
 *
 * Contract: [`SplitLedger.release`](https://github.com/6529-Collections/6529-stream/blob/83b9ac91545f678439ea8d25f875c5c0e4d6936e/src/economics/SplitLedger.sol)
 * on the royalty vault, whose payees are `Splits.royaltyPayees(sellerVault, feeRecipient, feeShare)`.
 *
 * A royalty vault nobody has created yet is created first, as `releaseFromVault` does. The
 * seller vault needs no creation to be paid: its address holds what is moved on.
 *
 * Without `vault` it collects from the work's royalty receiver now. A work whose fee share the
 * network lowered had another royalty vault before, and what that one holds stays there. To
 * collect it, pass that vault's address as `vault` (`readEarlierRoyaltyVaults(...)[i].receiver`).
 * The events of earlier vaults are scanned only for a `vault` that is not the receiver now.
 *
 * @returns the transaction, the amount moved to the seller vault and `vaultCreated`; or null
 * when the work has no separate royalty vault, its payees cannot be found, or nothing waits
 * there.
 * @throws FlowError `INVALID_INPUT` when `vault` is neither the work's royalty receiver nor one
 * of its earlier royalty vaults. Nothing is sent.
 */
export async function collectRoyalties(
  clients: StreamClients,
  instance: StreamInstance,
  args: { readonly token?: Address; readonly tokenId: bigint; readonly asset?: Address; readonly vault?: Address }
): Promise<VaultReleased | null> {
  const named = args.vault;
  const ref = { ...(args.token ? { token: args.token } : {}), tokenId: args.tokenId };
  let vault: Pick<RoyaltyVault, "split" | "sellerShare"> | undefined;
  if (named !== undefined) {
    // The token names its royalty receiver now in one call. Only another address is looked for
    // among the earlier vaults, which takes a scan of events. So neither read depends on the other.
    await assertInstanceChain(clients.public, instance);
    const { royaltyReceiver } = await readContract(clients.public, { address: args.token ?? instance.addresses.stream, abi: stream6529Abi, functionName: "workOf", args: [args.tokenId] });
    if (!isAddressEqual(named, royaltyReceiver)) {
      vault = (await readEarlierRoyaltyVaults(clients.public, instance, ref)).find((entry) => isAddressEqual(entry.receiver, named));
      if (!vault) {
        throw new FlowError(
          "INVALID_INPUT",
          `${named} is not a royalty vault of this work: it is neither the royalty receiver now (${royaltyReceiver}) nor a vault the work had before its fee share was lowered.`
        );
      }
    }
  }
  vault ??= await readRoyaltyVault(clients.public, instance, ref);
  if (!vault.split || !vault.sellerShare) return null;
  if ((args.asset === undefined || isAddressEqual(args.asset, CURRENCY_ETH)) && vault.sellerShare.releasable === 0n) return null;
  const payees = vault.split.payees.map((payee) => payee.listed);
  return releaseFromVault(clients, instance, { payees, index: vault.sellerShare.index, ...(args.asset ? { asset: args.asset } : {}) });
}
