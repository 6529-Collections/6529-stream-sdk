// SPDX-License-Identifier: Apache-2.0
import { type Address, type Client } from "viem";
import { getBalance, readContract } from "viem/actions";

import { CURRENCY_ETH } from "../constants.js";
import { consolidationAdapterAbi } from "../generated/abis/ConsolidationAdapter.js";
import { governedVaultAbi } from "../generated/abis/GovernedVault.js";
import { revenueEscrowAbi } from "../generated/abis/RevenueEscrow.js";
import { assertInstanceChain, type StreamInstance } from "../instance.js";
import { chainTime } from "./chain.js";

/** What the escrow holds for one account in one asset. */
export interface EscrowCredit {
  readonly wallet: Address;
  readonly asset: Address;
  /** Everything owed: anyone can pay it out to the wallet with `flushEscrow`. */
  readonly owed: bigint;
  /** The part that has waited the unclaimed period and can be moved to the network now (`expireEscrow`). */
  readonly expirableNow: bigint;
}

/**
 * What the revenue escrow holds for an account.
 *
 * A payment that could not be delivered is credited here instead, so the sale still settles. A
 * wallet that refused ETH and a token that blocks an address are two causes. The credit waits
 * for anyone to flush it to the wallet it was made for. A credit nobody flushes for the
 * unclaimed period (180 days at launch) can be moved to the network.
 *
 * Contract: [`RevenueEscrow.owed`,
 * `expirableAt`](https://github.com/6529-Collections/6529-stream/blob/75eb69772d29c743aee15b0f1cc39ea689613da1/src/economics/RevenueEscrow.sol).
 */
export async function readEscrow(client: Client, instance: StreamInstance, wallet: Address, asset: Address = CURRENCY_ETH): Promise<EscrowCredit> {
  await assertInstanceChain(client, instance);
  const escrow = { address: instance.addresses.revenueEscrow, abi: revenueEscrowAbi } as const;
  const now = await chainTime(client);
  const [owed, expirableNow] = await Promise.all([
    readContract(client, { ...escrow, functionName: "owed", args: [wallet, asset] }),
    readContract(client, { ...escrow, functionName: "expirableAt", args: [wallet, asset, now] }),
  ]);
  return { wallet, asset, owed, expirableNow };
}

/** One of the network's two vaults. */
export interface NetworkVault {
  /** `"fee"`: the network's share of sales and royalties. `"museum"`: unsold curated works. */
  readonly vault: "fee" | "museum";
  readonly address: Address;
  /** Where the vault forwards what it holds: the network's own setting. */
  readonly destination: Address;
  /** ETH the vault holds now, which anyone can forward to the destination. */
  readonly balance: bigint;
  /** ETH the escrow holds for the vault. */
  readonly escrowed: bigint;
}

/**
 * The network's fee vault and museum vault: where each forwards to, and the ETH each holds.
 * Neither vault can send anywhere but its destination; anyone can trigger the forward
 * (`forwardVault`).
 *
 * Contract:
 * [`GovernedVault.destination`](https://github.com/6529-Collections/6529-stream/blob/75eb69772d29c743aee15b0f1cc39ea689613da1/src/economics/GovernedVault.sol),
 * and `RevenueEscrow.owed`.
 */
export async function readNetworkVaults(client: Client, instance: StreamInstance): Promise<NetworkVault[]> {
  await assertInstanceChain(client, instance);
  const vaults = [
    { vault: "fee", address: instance.addresses.feeVault },
    { vault: "museum", address: instance.addresses.museumVault },
  ] as const;
  return Promise.all(
    vaults.map(async ({ vault, address }): Promise<NetworkVault> => {
      const [destination, balance, escrowed] = await Promise.all([
        readContract(client, { address, abi: governedVaultAbi, functionName: "destination" }),
        getBalance(client, { address }),
        readContract(client, { address: instance.addresses.revenueEscrow, abi: revenueEscrowAbi, functionName: "owed", args: [address, CURRENCY_ETH] }),
      ]);
      return { vault, address, destination, balance, escrowed };
    })
  );
}

/**
 * Whether `wallet` is consolidated with `root` in the 6529 delegation contract (use case 999,
 * all collections, registered in both directions and not expired). A consolidated wallet acts
 * for the root's account with the same rights.
 *
 * Consolidations are made in the delegation contract itself (`instance.delegation`), not in
 * these contracts.
 *
 * Contract:
 * [`ConsolidationAdapter.isConsolidated`](https://github.com/6529-Collections/6529-stream/blob/75eb69772d29c743aee15b0f1cc39ea689613da1/src/identity/ConsolidationAdapter.sol).
 */
export async function readIsConsolidated(client: Client, instance: StreamInstance, root: Address, wallet: Address): Promise<boolean> {
  await assertInstanceChain(client, instance);
  return readContract(client, {
    address: instance.addresses.consolidationAdapter,
    abi: consolidationAdapterAbi,
    functionName: "isConsolidated",
    args: [root, wallet],
  });
}
