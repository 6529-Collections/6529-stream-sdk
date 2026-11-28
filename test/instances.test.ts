// SPDX-License-Identifier: Apache-2.0
import { readFileSync } from "node:fs";

import { getAddress } from "viem";
import { describe, expect, it } from "vitest";

import { instanceFromRecord, instances, latestInstance, sepoliaR9, type DeploymentRecord } from "../src/index.js";

// A copy of the r9 deployment record, as the contracts repository holds it at the commit the
// instance names (`sepoliaR9.record` at `sepoliaR9.recordCommit`).
const record = JSON.parse(readFileSync(new URL("./fixtures/sepolia-r9-record.json", import.meta.url), "utf8")) as DeploymentRecord;
const given = {
  name: sepoliaR9.name,
  network: sepoliaR9.network,
  openGate: sepoliaR9.openGate,
  holdersAtGenesis: sepoliaR9.governance.holdersAtGenesis,
  record: sepoliaR9.record,
  recordCommit: sepoliaR9.recordCommit,
};

describe("instances", () => {
  it("are listed by name, and the newest is named", () => {
    expect(instances[sepoliaR9.name]).toBe(sepoliaR9);
    expect(Object.values(instances).at(-1)).toBe(latestInstance);
  });

  it("an instance built from the r9 record equals the generated one", () => {
    expect(instanceFromRecord(sepoliaR9, record, given)).toEqual(sepoliaR9);
  });

  it("another deployment of the same code takes every address from its record", () => {
    const moved = (address: string) => getAddress(`0x${(BigInt(address) ^ 0xffffn).toString(16).padStart(40, "0")}`);
    const other: DeploymentRecord = {
      ...record,
      chainId: 31337,
      startBlock: 7,
      delegation: moved(record.delegation),
      contracts: Object.fromEntries(Object.entries(record.contracts).map(([name, entry]) => [name, { ...entry, address: moved(entry.address), block: 9 }])),
    };
    const local = instanceFromRecord(sepoliaR9, other, { name: "local", network: moved(sepoliaR9.network) });
    expect(local).toMatchObject({ name: "local", chainId: 31337, startBlock: 7n, openGate: null, delegation: other.delegation });
    expect(local.addresses.stream).toBe(moved(sepoliaR9.addresses.stream));
    expect(local.addresses.accessManager).toBe(moved(sepoliaR9.addresses.accessManager));
    expect(local.governance.holdersAtGenesis).toEqual([]);
    // No address of the base instance is left anywhere in the new one.
    const text = JSON.stringify(local, (_, value: unknown) => (typeof value === "bigint" ? value.toString() : value)).toLowerCase();
    for (const address of [...Object.values(sepoliaR9.addresses), sepoliaR9.network, sepoliaR9.delegation]) expect(text).not.toContain(address.toLowerCase());
    // What belongs to the code, not to the deployment, is the base's.
    expect(local.protocol).toBe(sepoliaR9.protocol);
    expect(local.sourceCommit).toBe(sepoliaR9.sourceCommit);
  });

  it("a record of other code, an unconfirmed one, or one lacking a contract is refused", () => {
    expect(() => instanceFromRecord(sepoliaR9, { ...record, sourceCommit: "0".repeat(40) }, given)).toThrow(/generate an instance/);
    expect(() => instanceFromRecord(sepoliaR9, { ...record, confirmed: false }, given)).toThrow(/not confirmed/);
    const rest = Object.fromEntries(Object.entries(record.contracts).filter(([name]) => name !== "Stream6529"));
    expect(() => instanceFromRecord(sepoliaR9, { ...record, contracts: rest }, given)).toThrow(/Stream6529/);
  });
});
