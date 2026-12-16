// SPDX-License-Identifier: Apache-2.0
import { getAddress } from "viem";
import { describe, expect, it } from "vitest";

import { instanceFromRecord, instances, latestInstance, sepoliaR13, type DeploymentRecord } from "../src/index.js";
import { instance, record } from "./helpers/instance.js";

const given = {
  name: instance.name,
  network: instance.network,
  openGate: instance.openGate,
  holdersAtGenesis: instance.governance.holdersAtGenesis,
  record: instance.record,
  recordCommit: instance.recordCommit,
};

describe("instances", () => {
  it("are listed by name, and the newest is named", () => {
    expect(instances[instance.name]).toBe(instance);
    expect(instances).toEqual({ "sepolia-r13": sepoliaR13 });
    expect(Object.values(instances).at(-1)).toBe(latestInstance);
    expect(latestInstance).toBe(sepoliaR13);
  });

  // On the newest instance this would compare the instance with itself, so it is skipped there.
  it.skipIf(instance === latestInstance)("an older instance was built from code with the same protocol strings and governance table as the newest", () => {
    // The library carries one set of ABIs, the newest instance's. An older instance stays only
    // while what the library reads kept its shape: here that is checked for what is generated.
    const shape = (governance: typeof instance.governance) => ({
      roles: governance.roles,
      functions: governance.functions.map(({ contract, signature, selector, role, delay }) => ({ contract, signature, selector, role, delay })),
      settings: governance.settings.map(({ contract, getter }) => ({ contract, getter })),
    });
    expect(instance.protocol).toEqual(latestInstance.protocol);
    expect(instance.recordNames).toEqual(latestInstance.recordNames);
    expect(Object.keys(instance.addresses)).toEqual(Object.keys(latestInstance.addresses));
    expect(shape(instance.governance)).toEqual(shape(latestInstance.governance));
  });

  it("an instance built from its record equals the generated one", () => {
    expect(instanceFromRecord(instance, record, given)).toEqual(instance);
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
    const local = instanceFromRecord(instance, other, { name: "local", network: moved(instance.network) });
    expect(local).toMatchObject({ name: "local", chainId: 31337, startBlock: 7n, openGate: null, delegation: other.delegation });
    expect(local.addresses.stream).toBe(moved(instance.addresses.stream));
    expect(local.addresses.accessManager).toBe(moved(instance.addresses.accessManager));
    expect(local.governance.holdersAtGenesis).toEqual([]);
    // No address of the base instance is left anywhere in the new one.
    const text = JSON.stringify(local, (_, value: unknown) => (typeof value === "bigint" ? value.toString() : value)).toLowerCase();
    for (const address of [...Object.values(instance.addresses), instance.network, instance.delegation]) expect(text).not.toContain(address.toLowerCase());
    // What belongs to the code, not to the deployment, is the base's.
    expect(local.protocol).toBe(instance.protocol);
    expect(local.sourceCommit).toBe(instance.sourceCommit);
  });

  it("a record of other code, an unconfirmed one, or one lacking a contract is refused", () => {
    expect(() => instanceFromRecord(instance, { ...record, sourceCommit: "0".repeat(40) }, given)).toThrow(/generate an instance/);
    expect(() => instanceFromRecord(instance, { ...record, confirmed: false }, given)).toThrow(/not confirmed/);
    const rest = Object.fromEntries(Object.entries(record.contracts).filter(([name]) => name !== "Stream6529"));
    expect(() => instanceFromRecord(instance, { ...record, contracts: rest }, given)).toThrow(/Stream6529/);
  });

  it("the record of an earlier instance is refused as a record of this instance's code", () => {
    // r12 was built from another commit, so its record makes no instance from r13's code. Only
    // the source commit of the record is read before the refusal.
    const r12SourceCommit = "75eb69772d29c743aee15b0f1cc39ea689613da1";
    expect(record.sourceCommit).not.toBe(r12SourceCommit);
    expect(() => instanceFromRecord(instance, { ...record, sourceCommit: r12SourceCommit }, given)).toThrow(/generate an instance/);
  });
});
