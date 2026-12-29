// SPDX-License-Identifier: Apache-2.0
import { encodeAbiParameters, getContractAddress, isAddressEqual, keccak256, zeroAddress, type Address, type Hex } from "viem";

import { DENOMINATOR, MAX_PAYEES, ZERO_HASH } from "../constants.js";
import { FlowError } from "../errors.js";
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
 * Throws unless `payees` is a list `ledger` creates a vault for. The rules are those of
 * `Splits.validate`, in its order, and each refusal carries the ledger's own error for the rule
 * as `contractError`.
 */
function assertPayeeList(ledger: Address, payees: readonly Payee[]): void {
  const refuse = (contractError: string, rule: string): never => {
    throw new FlowError("INVALID_INPUT", `${rule} The ledger creates no vault for such a payee list (${contractError}).`, { contractError });
  };
  if (payees.length === 0 || payees.length > MAX_PAYEES) {
    refuse("PayeeCountOutOfRange", `A vault has 1 to ${MAX_PAYEES} payees, and this list has ${payees.length}.`);
  }
  let total = 0;
  payees.forEach((payee, index) => {
    const { artistId, account, share } = payee;
    if ((artistId === 0n) === isAddressEqual(account, zeroAddress)) {
      refuse("InvalidPayee", `Payee ${index} must be named by artist ID or by address, exactly one of the two.`);
    }
    if (!Number.isInteger(share) || share <= 0) refuse("InvalidPayee", `Payee ${index} has no share: every payee's share is a whole number above zero.`);
    if (artistId < 0n || artistId >> 160n !== 0n) refuse("InvalidPayee", `Payee ${index} names an artist ID of more than 160 bits, which no account has.`);
    if (isAddressEqual(account, ledger)) refuse("InvalidPayee", `Payee ${index} is the ledger itself, which pays nothing to itself.`);
    const previous = payees[index - 1];
    if (previous && !(previous.artistId < artistId || (previous.artistId === artistId && BigInt(previous.account) < BigInt(account)))) {
      refuse("PayeesNotCanonical", `Payee ${index} is out of order: payees are listed by artist ID, then by address, each once (use canonicalPayees).`);
    }
    total += share;
  });
  if (total !== DENOMINATOR) refuse("SharesDoNotSum", `The payees' shares add up to ${total}, and a vault's shares add up to ${DENOMINATOR}.`);
}

/**
 * The address of the vault (split wallet) of a payee list, computed here. A vault's address is
 * fixed by its payees: the ledger creates it with CREATE2 from one init code, with the salt
 * `keccak256(abi.encode(keccak256(abi.encode(payees)), salt))`.
 *
 * ETH sent to the address is held for the payees even before the vault is created.
 *
 * Use this, not an RPC's answer, for any vault address that goes into a signature.
 *
 * The list must be one the ledger creates a vault for:
 *
 * - 1 to 64 payees (`MAX_PAYEES`);
 * - each named by a creator ID or by an address, exactly one of the two, with a creator ID of
 *   at most 160 bits;
 * - each with a share above zero, and the shares add up to 100,000;
 * - in strictly ascending order of creator ID and then address, so no payee twice
 *   (`canonicalPayees`);
 * - the ledger itself is not a payee.
 *
 * The ledger refuses to create a vault for any other list, so it releases nothing from the
 * address such a list would have. No address is computed for one.
 *
 * Contract: [`SplitLedger.walletFor`](https://github.com/6529-Collections/6529-stream/blob/83b9ac91545f678439ea8d25f875c5c0e4d6936e/src/economics/SplitLedger.sol)
 * (`_walletSalt`, `walletInitCodeHash`), and
 * [`Splits.validate`](https://github.com/6529-Collections/6529-stream/blob/83b9ac91545f678439ea8d25f875c5c0e4d6936e/src/economics/Splits.sol).
 *
 * @throws FlowError `INVALID_INPUT` for a list that breaks one of the rules. Its message names
 * the rule, and its `contractError` is the ledger's error for it (`PayeeCountOutOfRange`,
 * `InvalidPayee`, `PayeesNotCanonical`, `SharesDoNotSum`).
 */
export function vaultAddress(instance: Pick<StreamInstance, "addresses" | "protocol">, payees: readonly Payee[], salt: Hex = ZERO_HASH): Address {
  return vaultAddressOf(instance.addresses.splitLedger, instance.protocol.vaultInitCodeHash, payees, salt);
}

/**
 * `vaultAddress` for a ledger and init code hash given directly. The payee list is held to the
 * same rules, with `ledger` as the ledger that is no payee.
 *
 * @throws FlowError `INVALID_INPUT` for a list the ledger creates no vault for.
 */
export function vaultAddressOf(ledger: Address, initCodeHash: Hex, payees: readonly Payee[], salt: Hex = ZERO_HASH): Address {
  assertPayeeList(ledger, payees);
  const configHash = keccak256(encodeAbiParameters(PAYEES, [payees]));
  return getContractAddress({
    opcode: "CREATE2",
    from: ledger,
    salt: keccak256(encodeAbiParameters([{ type: "bytes32" }, { type: "bytes32" }], [configHash, salt])),
    bytecodeHash: initCodeHash,
  });
}
