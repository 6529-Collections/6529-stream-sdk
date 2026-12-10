// SPDX-License-Identifier: Apache-2.0
import { encodeAbiParameters, getContractAddress, keccak256, type Address, type Hex } from "viem";

import { ZERO_HASH } from "../constants.js";
import type { StreamInstance } from "../instance.js";
import type { Payee } from "../types.js";

const PAYEES = [
  {
    type: "tuple[]",
    components: [
      { name: "artistId", type: "uint256" },
      { name: "account", type: "address" },
      { name: "share", type: "uint32" },
    ],
  },
] as const;

/**
 * The address of the vault (split wallet) of a payee list, computed here. A vault's address is
 * fixed by its payees: the ledger creates it with CREATE2 from one init code, with the salt
 * `keccak256(abi.encode(keccak256(abi.encode(payees)), salt))`.
 *
 * ETH sent to the address is held for the payees even before the vault is created.
 *
 * Use this, not an RPC's answer, for any vault address that goes into a signature.
 *
 * Contract: [`SplitLedger.walletFor`](https://github.com/6529-Collections/6529-stream/blob/75eb69772d29c743aee15b0f1cc39ea689613da1/src/economics/SplitLedger.sol)
 * (`_walletSalt`, `walletInitCodeHash`).
 */
export function vaultAddress(instance: Pick<StreamInstance, "addresses" | "protocol">, payees: readonly Payee[], salt: Hex = ZERO_HASH): Address {
  return vaultAddressOf(instance.addresses.splitLedger, instance.protocol.vaultInitCodeHash, payees, salt);
}

/** `vaultAddress` for a ledger and init code hash given directly. */
export function vaultAddressOf(ledger: Address, initCodeHash: Hex, payees: readonly Payee[], salt: Hex = ZERO_HASH): Address {
  const configHash = keccak256(encodeAbiParameters(PAYEES, [payees]));
  return getContractAddress({
    opcode: "CREATE2",
    from: ledger,
    salt: keccak256(encodeAbiParameters([{ type: "bytes32" }, { type: "bytes32" }], [configHash, salt])),
    bytecodeHash: initCodeHash,
  });
}
