// SPDX-License-Identifier: Apache-2.0
/**
 * The parts of the vault reads that take an address the caller has read already. `readVault`
 * and `readRoyaltyVault` check the chain and call them; `readWorkPage` passes the royalty
 * receiver of the work it has read, so that the vault is the one that work names.
 */
import { getAbiItem, isAddressEqual, zeroAddress, type Address, type Client } from "viem";
import { readContract } from "viem/actions";

import { DENOMINATOR, PRODUCT, ZERO_HASH } from "../constants.js";
import { StreamSdkError } from "../errors.js";
import { economicsResolverAbi } from "../generated/abis/EconomicsResolver.js";
import { englishAuctionAbi } from "../generated/abis/EnglishAuction.js";
import { splitLedgerAbi } from "../generated/abis/SplitLedger.js";
import { saleId as saleIdOf } from "../hashing/ids.js";
import { vaultAddress } from "../hashing/vault.js";
import type { StreamInstance } from "../instance.js";
import type { Payee } from "../types.js";
import { orOnRevert, scanEvents, type LogScanOptions } from "./chain.js";
import { royaltyPayees, type RoyaltyVault } from "./vault.js";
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

/** The work a royalty vault is read for: its token, and the royalty receiver its `workOf` answers. */
export interface RoyaltyOf {
  readonly token: Address;
  readonly tokenId: bigint;
  readonly receiver: Address;
}

/** What the English auction keeps of a work's sale after it settled: the seller vault and the network's share. */
interface SaleTerms {
  readonly seller: Address;
  readonly feeShare: number;
}

/** The terms of the work's sale on the English auction, or null for a work the auction has no sale of. */
async function saleTermsOf(client: Client, instance: StreamInstance, work: RoyaltyOf): Promise<SaleTerms | null> {
  // The auction reverts with UnknownSale for a work it has no sale of. Only that error says so.
  const sale = await orOnRevert(
    readContract(client, { address: instance.addresses.englishAuction, abi: englishAuctionAbi, functionName: "auction", args: [saleIdOf(work.token, work.tokenId)] }),
    null,
    "UnknownSale"
  );
  if (!sale || isAddressEqual(sale.seller, zeroAddress)) return null;
  return { seller: sale.seller, feeShare: Number(sale.feeShare) };
}

/**
 * The payee list of a royalty vault nobody has created, which no event carries. It is built as
 * the terms module built it at the mint: the sale's seller vault, the network's share of the
 * sale, and the network's fee recipient.
 *
 * A list is answered only when it derives `work.receiver`. So a share or a fee recipient that
 * changed after the mint answers null and never the payees of another vault.
 */
async function rebuiltRoyaltyPayees(client: Client, instance: StreamInstance, work: RoyaltyOf, sale: SaleTerms): Promise<Payee[] | null> {
  // With no share there is no royalty vault, and the terms module sets no share of everything.
  if (sale.feeShare <= 0 || sale.feeShare >= DENOMINATOR) return null;
  const product = isAddressEqual(work.token, instance.addresses.stream) ? PRODUCT.STREAM : PRODUCT.INDEPENDENT;
  // The ledger's network vault first; the product's own fee recipient is read only when that one does not fit.
  const recipients = [
    () => readContract(client, { address: instance.addresses.splitLedger, abi: splitLedgerAbi, functionName: "network" }),
    () => readContract(client, { address: instance.addresses.economics, abi: economicsResolverAbi, functionName: "networkFeeRecipient", args: [product] }),
  ];
  // The ledger itself is no payee of its own vaults, so a list that names it has no vault.
  const noPayee = (account: Address) => isAddressEqual(account, zeroAddress) || isAddressEqual(account, instance.addresses.splitLedger);
  if (noPayee(sale.seller)) return null;
  for (const read of recipients) {
    const recipient = await read();
    if (isAddressEqual(recipient, sale.seller) || noPayee(recipient)) continue;
    const payees = royaltyPayees(sale.seller, recipient, sale.feeShare);
    if (isAddressEqual(vaultAddress(instance, payees), work.receiver)) return payees;
  }
  return null;
}

/**
 * The royalty vault of `work`, at the royalty receiver its `workOf` answers.
 *
 * The payees of a vault the ledger has created are read from its `WalletCreated` event. A sale
 * started on the auction itself creates no vault, so the payees of a vault nobody has created
 * are rebuilt from the work's sale (`rebuiltRoyaltyPayees`).
 */
export async function royaltyVaultOf(client: Client, instance: StreamInstance, work: RoyaltyOf, options: LogScanOptions): Promise<RoyaltyVault> {
  const { receiver } = work;
  const none: RoyaltyVault = { receiver, split: null, sellerShare: null };
  if (isAddressEqual(receiver, zeroAddress)) return none;
  const created = await vaultOf(client, instance, receiver, options);
  if (!created) {
    const sale = await saleTermsOf(client, instance, work);
    const payees = sale ? await rebuiltRoyaltyPayees(client, instance, work, sale) : null;
    if (!sale || !payees) return none;
    const split = await readSplit(client, instance, payees);
    const sellerShare = split.payees.find((payee) => isAddressEqual(payee.listed.account, sale.seller)) ?? null;
    return sellerShare ? { receiver, split, sellerShare } : none;
  }
  // In a royalty vault both payees are fixed addresses.
  if (created.payees.length !== 2 || !created.payees.every((payee) => payee.artistId === 0n)) return none;
  // The work's sale names its seller vault, created or not. That comes first: the fee recipient
  // can be a vault of the ledger too, so being a vault does not say which payee is the seller.
  const sale = await saleTermsOf(client, instance, work);
  if (sale) {
    // A sale that names neither payee did not build this vault, so no seller share is guessed.
    const named = created.payees.find((payee) => isAddressEqual(payee.listed.account, sale.seller));
    return named ? { receiver, split: created, sellerShare: named } : none;
  }
  // With no sale of the work on the auction, the seller vault is the payee that is a vault of
  // the ledger, when exactly one of them is.
  const vaults: Split["payees"][number][] = [];
  for (const payee of created.payees) {
    const isVault = await readContract(client, { address: instance.addresses.splitLedger, abi: splitLedgerAbi, functionName: "isWallet", args: [payee.listed.account] });
    if (isVault) vaults.push(payee);
  }
  const [only] = vaults;
  return only && vaults.length === 1 ? { receiver, split: created, sellerShare: only } : none;
}
