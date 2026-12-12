// SPDX-License-Identifier: Apache-2.0
import { getAddress, toHex, zeroAddress, type Address } from "viem";
import { describe, expect, it } from "vitest";

import { canonicalPayees, MAX_PAYEES, readSplit, royaltyPayees, vaultAddress, vaultAddressOf, type Payee } from "./helpers/exports.js";
import { instance } from "./helpers/instance.js";
import { mockWork } from "./helpers/work.js";

const account = (n: number): Address => getAddress(toHex(n, { size: 20 }));
const ledger = instance.addresses.splitLedger;
const fixed = (n: number, share: number): Payee => ({ artistId: 0n, account: account(n), share });
const byArtist = (id: bigint, share: number): Payee => ({ artistId: id, account: zeroAddress, share });
const addressOf = (payees: readonly Payee[]) => vaultAddressOf(ledger, instance.protocol.vaultInitCodeHash, payees);
/** The error a list is refused with: the library's code, and the ledger's own error for the rule. */
const refusal = (contractError: string) => expect.objectContaining({ name: "FlowError", code: "INVALID_INPUT", contractError });
const refused = (payees: readonly Payee[]): unknown => {
  try {
    addressOf(payees);
  } catch (error) {
    return error;
  }
  return null;
};

describe("a vault address is computed only for a payee list the ledger accepts (Splits.validate)", () => {
  it("answers for a canonical list, as before", () => {
    expect(refused([fixed(1, 40_000), fixed(2, 35_000), byArtist(7n, 25_000)])).toBeNull();
    expect(refused([byArtist(7n, 100_000)])).toBeNull();
  });

  it("refuses no payee and more than 64 payees", () => {
    expect(MAX_PAYEES).toBe(64);
    expect(refused([])).toEqual(refusal("PayeeCountOutOfRange"));
    const many = (count: number) => Array.from({ length: count }, (_, index) => fixed(index + 1, index === 0 ? 100_000 - (count - 1) : 1));
    expect(refused(many(64))).toBeNull();
    expect(refused(many(65))).toEqual(refusal("PayeeCountOutOfRange"));
    expect((refused(many(65)) as Error).message).toMatch(/1 to 64 payees.*65/);
  });

  it("refuses a payee named both ways, or neither way", () => {
    expect(refused([{ artistId: 7n, account: account(1), share: 100_000 }])).toEqual(refusal("InvalidPayee"));
    expect(refused([{ artistId: 0n, account: zeroAddress, share: 100_000 }])).toEqual(refusal("InvalidPayee"));
  });

  it("refuses a payee with no share", () => {
    expect(refused([fixed(1, 0), fixed(2, 100_000)])).toEqual(refusal("InvalidPayee"));
    expect((refused([fixed(1, 0), fixed(2, 100_000)]) as Error).message).toMatch(/Payee 0 .*share/);
  });

  it("refuses an artist ID of more than 160 bits", () => {
    expect(refused([byArtist((1n << 160n) - 1n, 100_000)])).toBeNull();
    expect(refused([byArtist(1n << 160n, 100_000)])).toEqual(refusal("InvalidPayee"));
  });

  it("refuses the ledger itself as a payee", () => {
    const withLedger = canonicalPayees([{ artistId: 0n, account: ledger, share: 50_000 }, fixed(1, 50_000)]);
    expect(refused(withLedger)).toEqual(refusal("InvalidPayee"));
    // Another ledger's list may name this address: the rule is about the ledger asked.
    expect(vaultAddressOf(account(99), instance.protocol.vaultInitCodeHash, withLedger)).toMatch(/^0x/);
  });

  it("refuses a list that is out of order, and the same payee twice", () => {
    expect(refused([fixed(2, 50_000), fixed(1, 50_000)])).toEqual(refusal("PayeesNotCanonical"));
    expect(refused([byArtist(7n, 50_000), fixed(1, 50_000)])).toEqual(refusal("PayeesNotCanonical"));
    expect(refused([fixed(1, 50_000), fixed(1, 50_000)])).toEqual(refusal("PayeesNotCanonical"));
    expect((refused([fixed(2, 50_000), fixed(1, 50_000)]) as Error).message).toMatch(/Payee 1 is out of order/);
  });

  it("refuses shares that do not add up to 100,000", () => {
    expect(refused([fixed(1, 50_000), fixed(2, 49_999)])).toEqual(refusal("SharesDoNotSum"));
    expect(refused([fixed(1, 50_000), fixed(2, 50_001)])).toEqual(refusal("SharesDoNotSum"));
    expect((refused([fixed(1, 50_000), fixed(2, 49_999)]) as Error).message).toMatch(/99999/);
  });

  it("vaultAddress applies the same rules with the instance's ledger", () => {
    expect(() => vaultAddress(instance, [fixed(2, 50_000), fixed(1, 50_000)])).toThrow(refusal("PayeesNotCanonical") as never);
    expect(() => vaultAddress(instance, [{ artistId: 0n, account: ledger, share: 100_000 }])).toThrow(refusal("InvalidPayee") as never);
    expect(vaultAddress(instance, [fixed(1, 50_000), fixed(2, 50_000)])).toBe(addressOf([fixed(1, 50_000), fixed(2, 50_000)]));
  });

  it("a royalty vault's list passes: two fixed payees in address order", () => {
    expect(refused(royaltyPayees(account(9), account(3), 25_000))).toBeNull();
    expect(refused(royaltyPayees(account(3), account(9), 25_000))).toBeNull();
  });
});

describe("readSplit", () => {
  it("refuses a list the ledger refuses before it asks the chain", async () => {
    const mock = mockWork();
    await expect(readSplit(mock.client, instance, [fixed(2, 50_000), fixed(1, 50_000)])).rejects.toMatchObject({ code: "INVALID_INPUT", contractError: "PayeesNotCanonical" });
    expect(mock.calls).toEqual([]);
  });
});
