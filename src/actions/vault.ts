// SPDX-License-Identifier: Apache-2.0
import { isAddressEqual, parseEventLogs, type Address } from "viem";
import { readContract } from "viem/actions";

import { CURRENCY_ETH, ZERO_HASH } from "../constants.js";
import { FlowError } from "../errors.js";
import { accountsAbi } from "../generated/abis/Accounts.js";
import { splitLedgerAbi } from "../generated/abis/SplitLedger.js";
import type { StreamInstance } from "../instance.js";
import { readRoyaltyVault } from "../reads/vault.js";
import type { Payee } from "../types.js";
import { accountOf, send, type Sent, type StreamClients } from "./shared.js";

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
 * Refuses, with the reason, a release the ledger would refuse: for a payee named by artist ID
 * the caller must be the account's payout address (the artist's other wallets cannot), and a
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

/**
 * Pays a payee its share of what a vault holds. Sale proceeds are held in a work's seller
 * vault until each payee takes its part; royalties arrive there through the royalty vault
 * (`collectRoyalties`). The money goes to the payee: an artist account's payout address, or
 * the fixed address. For a payee named by artist ID the call must come from that account's
 * payout address; a payee named by a fixed address can be paid out by anyone.
 *
 * Contract: [`SplitLedger.release`](https://github.com/6529-Collections/6529-stream/blob/034b31312eea83222b65489d0dad5913bedafb50/src/economics/SplitLedger.sol)
 * with salt zero, as a work's seller vault is derived. `readSplit` shows what is releasable.
 *
 * @returns the transaction and the amount paid, in the asset's smallest unit.
 */
export async function releaseFromVault(clients: StreamClients, instance: StreamInstance, args: VaultRelease): Promise<Sent & { amount: bigint }> {
  await assertPayee(clients, instance, args, false);
  const sent = await send(clients, instance, {
    address: instance.addresses.splitLedger,
    abi: splitLedgerAbi,
    functionName: "release",
    args: [args.payees, ZERO_HASH, args.asset ?? CURRENCY_ETH, BigInt(args.index)],
  });
  return { ...sent, amount: amountOf(sent, instance, args.index) };
}

/**
 * As `releaseFromVault`, but the payee sends its share to `recipient` instead of its own
 * address. Only the payee itself may: the account's payout address, or the fixed address.
 *
 * Contract: [`SplitLedger.releaseTo`](https://github.com/6529-Collections/6529-stream/blob/034b31312eea83222b65489d0dad5913bedafb50/src/economics/SplitLedger.sol).
 */
export async function releaseFromVaultTo(
  clients: StreamClients,
  instance: StreamInstance,
  args: VaultRelease & { readonly recipient: Address }
): Promise<Sent & { amount: bigint }> {
  await assertPayee(clients, instance, args, true);
  const sent = await send(clients, instance, {
    address: instance.addresses.splitLedger,
    abi: splitLedgerAbi,
    functionName: "releaseTo",
    args: [args.payees, ZERO_HASH, args.asset ?? CURRENCY_ETH, BigInt(args.index), args.recipient],
  });
  return { ...sent, amount: amountOf(sent, instance, args.index) };
}

/**
 * Moves a work's royalties on from its royalty vault to its seller vault. Royalties from
 * marketplaces are paid to the royalty vault, which splits them between the network and the
 * work's seller vault; this pays out the seller vault's part (and the network's with it).
 * Anyone may call it. The work's payees then take their shares with `releaseFromVault`.
 *
 * Contract: [`SplitLedger.release`](https://github.com/6529-Collections/6529-stream/blob/034b31312eea83222b65489d0dad5913bedafb50/src/economics/SplitLedger.sol)
 * on the royalty vault, whose payees are `Splits.royaltyPayees(sellerVault, feeRecipient, feeShare)`.
 *
 * @returns the transaction and the amount moved to the seller vault, or null when the work
 * has no separate royalty vault or nothing waits there.
 */
export async function collectRoyalties(
  clients: StreamClients,
  instance: StreamInstance,
  args: { readonly token?: Address; readonly tokenId: bigint; readonly asset?: Address }
): Promise<(Sent & { amount: bigint }) | null> {
  const vault = await readRoyaltyVault(clients.public, instance, args);
  if (!vault.split || !vault.sellerShare) return null;
  if ((args.asset === undefined || isAddressEqual(args.asset, CURRENCY_ETH)) && vault.sellerShare.releasable === 0n) return null;
  const payees = vault.split.payees.map((payee) => ({ artistId: payee.artistId, account: payee.account, share: payee.share }));
  return releaseFromVault(clients, instance, { payees, index: vault.sellerShare.index, ...(args.asset ? { asset: args.asset } : {}) });
}
