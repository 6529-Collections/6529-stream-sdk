// SPDX-License-Identifier: Apache-2.0
import { readFileSync } from "node:fs";

import { getAddress } from "viem";
import { describe, expect, it } from "vitest";

import { instanceFromRecord, instances, latestInstance, sepoliaR10, type DeploymentRecord } from "../src/index.js";

// A copy of the r10 deployment record, as the contracts repository holds it at the commit the
// instance names (`sepoliaR10.record` at `sepoliaR10.recordCommit`).
const record = JSON.parse(readFileSync(new URL("./fixtures/sepolia-r10-record.json", import.meta.url), "utf8")) as DeploymentRecord;
const given = {
  name: sepoliaR10.name,
  network: sepoliaR10.network,
  openGate: sepoliaR10.openGate,
  holdersAtGenesis: sepoliaR10.governance.holdersAtGenesis,
  record: sepoliaR10.record,
  recordCommit: sepoliaR10.recordCommit,
};

describe("instances", () => {
  it("are listed by name, and the newest is named", () => {
    expect(instances[sepoliaR10.name]).toBe(sepoliaR10);
    expect(Object.values(instances).at(-1)).toBe(latestInstance);
  });

  it("an instance built from the r10 record equals the generated one", () => {
    expect(instanceFromRecord(sepoliaR10, record, given)).toEqual(sepoliaR10);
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
    const local = instanceFromRecord(sepoliaR10, other, { name: "local", network: moved(sepoliaR10.network) });
    expect(local).toMatchObject({ name: "local", chainId: 31337, startBlock: 7n, openGate: null, delegation: other.delegation });
    expect(local.addresses.stream).toBe(moved(sepoliaR10.addresses.stream));
    expect(local.addresses.accessManager).toBe(moved(sepoliaR10.addresses.accessManager));
    expect(local.governance.holdersAtGenesis).toEqual([]);
    // No address of the base instance is left anywhere in the new one.
    const text = JSON.stringify(local, (_, value: unknown) => (typeof value === "bigint" ? value.toString() : value)).toLowerCase();
    for (const address of [...Object.values(sepoliaR10.addresses), sepoliaR10.network, sepoliaR10.delegation]) expect(text).not.toContain(address.toLowerCase());
    // What belongs to the code, not to the deployment, is the base's.
    expect(local.protocol).toBe(sepoliaR10.protocol);
    expect(local.sourceCommit).toBe(sepoliaR10.sourceCommit);
  });

  it("a record of other code, an unconfirmed one, or one lacking a contract is refused", () => {
    expect(() => instanceFromRecord(sepoliaR10, { ...record, sourceCommit: "0".repeat(40) }, given)).toThrow(/generate an instance/);
    expect(() => instanceFromRecord(sepoliaR10, { ...record, confirmed: false }, given)).toThrow(/not confirmed/);
    const rest = Object.fromEntries(Object.entries(record.contracts).filter(([name]) => name !== "Stream6529"));
    expect(() => instanceFromRecord(sepoliaR10, { ...record, contracts: rest }, given)).toThrow(/Stream6529/);
  });
});
