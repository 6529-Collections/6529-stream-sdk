// SPDX-License-Identifier: Apache-2.0
/**
 * The parts of the vault reads that take an address the caller has read already. `readVault`
 * and `readRoyaltyVault` check the chain and call them; `readWorkPage` passes the royalty
 * receiver of the work it has read, so that the vault is the one that work names.
 */
import { getAbiItem, isAddressEqual, zeroAddress, type Address, type Client } from "viem";
import { readContract } from "viem/actions";

import { ZERO_HASH } from "../constants.js";
import { StreamSdkError } from "../errors.js";
import { splitLedgerAbi } from "../generated/abis/SplitLedger.js";
import type { StreamInstance } from "../instance.js";
import { scanEvents, type LogScanOptions } from "./chain.js";
import type { RoyaltyVault } from "./vault.js";
import { readSplit, type Split } from "./work.js";

const WALLET_CREATED = /*#__PURE__*/ getAbiItem({ abi: splitLedgerAbi, name: "WalletCreated" });

/** The vault at `wallet` with its payees, or null for a vault nobody has created yet. */
export async function vaultOf(client: Client, instance: StreamInstance, wallet: Address, options: LogScanOptions): Promise<Split | null> {
  const created = await scanEvents(client, instance, { address: instance.addresses.splitLedger, event: WALLET_CREATED, args: { wallet } }, options);
  const log = created[0];
  if (!log) return null;
  if (log.args.salt !== ZERO_HASH) throw new StreamSdkError("MISMATCH", `Vault ${wallet} was created with a salt this release does not handle.`);
  const split = await readSplit(client, instance, log.args.payees);
  if (!isAddressEqual(split.wallet, wallet)) {
    throw new StreamSdkError("MISMATCH", `The payee list in the WalletCreated event does not derive vault ${wallet}.`);
  }
  return split;
}

/** The royalty vault at `receiver`, the royalty receiver a work's `workOf` answers. */
export async function royaltyVaultOf(client: Client, instance: StreamInstance, receiver: Address, options: LogScanOptions): Promise<RoyaltyVault> {
  if (isAddressEqual(receiver, zeroAddress)) return { receiver, split: null, sellerShare: null };
  const split = await vaultOf(client, instance, receiver, options);
  // In a royalty vault both payees are fixed addresses, and the one that is itself a vault of the ledger is the seller vault.
  let sellerShare: Split["payees"][number] | null = null;
  if (split?.payees.length === 2 && split.payees.every((payee) => payee.artistId === 0n)) {
    for (const payee of split.payees) {
      const isVault = await readContract(client, { address: instance.addresses.splitLedger, abi: splitLedgerAbi, functionName: "isWallet", args: [payee.listed.account] });
      if (isVault) sellerShare = payee;
    }
  }
  return { receiver, split: sellerShare ? split : null, sellerShare };
}
