// SPDX-License-Identifier: Apache-2.0
import { isAddressEqual, parseEventLogs, type Address } from "viem";

import { CURRENCY_ETH, ZERO_HASH } from "../constants.js";
import { splitLedgerAbi } from "../generated/abis/SplitLedger.js";
import type { StreamInstance } from "../instance.js";
import type { Payee } from "../types.js";
import { send, type Sent, type StreamClients } from "./shared.js";

/** Which payee of which vault: the vault's payee list and the payee's position in it. */
export interface VaultRelease {
  /** The vault's payees, exactly as the item lists them (`readWorkItem(...).item.payees`). */
  readonly payees: readonly Payee[];
  /** The payee's index in `payees`. */
  readonly index: number;
  /** The asset to release. Default: ETH. */
  readonly asset?: Address;
}

function amountOf(sent: Sent, instance: StreamInstance, index: number): bigint {
  return parseEventLogs({ abi: splitLedgerAbi, logs: sent.receipt.logs, eventName: "Released" })
    .filter((log) => isAddressEqual(log.address, instance.addresses.splitLedger) && log.args.payee === BigInt(index))
    .reduce((sum, log) => sum + log.args.amount, 0n);
}

/**
 * Pays a payee its share of what a work's seller vault holds: sale proceeds and royalties are
 * held in the vault until each payee takes its part. The payee's own wallet sends it, and the
 * money goes to the payee: an artist account's payout address, or the fixed address.
 *
 * Contract: [`SplitLedger.release`](https://github.com/6529-Collections/6529-stream/blob/034b31312eea83222b65489d0dad5913bedafb50/src/economics/SplitLedger.sol)
 * with salt zero, as a work's seller vault is derived. `readSplit` shows what is releasable.
 *
 * @returns the transaction and the amount paid, in the asset's smallest unit.
 */
export async function releaseFromVault(clients: StreamClients, instance: StreamInstance, args: VaultRelease): Promise<Sent & { amount: bigint }> {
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
 * address.
 *
 * Contract: [`SplitLedger.releaseTo`](https://github.com/6529-Collections/6529-stream/blob/034b31312eea83222b65489d0dad5913bedafb50/src/economics/SplitLedger.sol).
 */
export async function releaseFromVaultTo(
  clients: StreamClients,
  instance: StreamInstance,
  args: VaultRelease & { readonly recipient: Address }
): Promise<Sent & { amount: bigint }> {
  const sent = await send(clients, instance, {
    address: instance.addresses.splitLedger,
    abi: splitLedgerAbi,
    functionName: "releaseTo",
    args: [args.payees, ZERO_HASH, args.asset ?? CURRENCY_ETH, BigInt(args.index), args.recipient],
  });
  return { ...sent, amount: amountOf(sent, instance, args.index) };
}
