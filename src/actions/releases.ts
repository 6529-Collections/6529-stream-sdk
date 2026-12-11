// SPDX-License-Identifier: Apache-2.0
/**
 * What the release actions share: a release from a vault nobody has created yet creates the
 * vault first. `releaseFromVault`, `releaseFromVaultTo` and `releaseSigned` send through here.
 */
import { readContract } from "viem/actions";

import { ZERO_HASH } from "../constants.js";
import { splitLedgerAbi } from "../generated/abis/SplitLedger.js";
import { vaultAddress } from "../hashing/vault.js";
import type { StreamInstance } from "../instance.js";
import { isContractRevert } from "../reads/chain.js";
import type { Payee } from "../types.js";
import { send, type Sent, type StreamClients } from "./shared.js";
import { tracked, type Progress } from "./steps.js";

/** A release that was sent, and the transaction that created its vault first, if one had to. */
export interface Released {
  readonly sent: Sent;
  /**
   * The `createWallet` transaction sent before the release, or null when none was sent. If
   * another transaction created the vault in the same moment, this one changed nothing and is
   * returned all the same: it was mined.
   */
  readonly vaultCreated: Sent | null;
}

/**
 * Sends a release from the vault of `payees`. When the ledger refuses it only because nobody
 * has created the vault (`WalletNotDeployed`), the vault is created and the release is sent
 * again.
 *
 * The ledger checks the caller and the amount before it looks for the vault, so a release it
 * would refuse for another reason creates nothing. `of.action` is the calling action and
 * `of.step` the contract function of its release: the error of a release that fails after the
 * creation was mined names both.
 */
export async function releasing(
  clients: StreamClients,
  instance: StreamInstance,
  of: { readonly action: string; readonly step: string; readonly payees: readonly Payee[] },
  release: () => Promise<Sent>
): Promise<Released> {
  try {
    return { sent: await release(), vaultCreated: null };
  } catch (error) {
    // `send` simulates before it sends: a contract's revert from it means that nothing was sent.
    if (!isContractRevert(error, "WalletNotDeployed")) throw error;
    const ledger = { address: instance.addresses.splitLedger, abi: splitLedgerAbi } as const;
    const vault = vaultAddress(instance, of.payees);
    // Another transaction can have created the vault since the simulation. The release then
    // needs no creation: it is tried once more as it is.
    if (await readContract(clients.public, { ...ledger, functionName: "isWallet", args: [vault] })) return { sent: await release(), vaultCreated: null };
    const progress: Progress = { action: of.action, transactions: [], step: "createWallet", context: { vault } };
    return tracked(progress, async () => {
      const vaultCreated = await send(clients, instance, { ...ledger, functionName: "createWallet", args: [of.payees, ZERO_HASH] });
      progress.transactions.push(vaultCreated.hash);
      progress.step = of.step;
      return { sent: await release(), vaultCreated };
    });
  }
}
