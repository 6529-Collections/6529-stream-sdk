// SPDX-License-Identifier: Apache-2.0
import { getAddress } from "viem";
import { describe, expect, it } from "vitest";

import { instanceFromRecord, instances, latestInstance, optInInstances, sepoliaR13, sepoliaR14, type DeploymentRecord } from "../src/index.js";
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
    expect(optInInstances).toEqual({ "sepolia-r14": sepoliaR14 });
    expect(sepoliaR13.capabilities?.primarySaleTermsV1).toBe(false);
    expect(sepoliaR14.capabilities?.primarySaleTermsV1).toBe(true);
    expect(sepoliaR14.sourceCommit).toBe("053291842d7eacdb6e29c484f36c1e36f476d21a");
    expect(sepoliaR14.recordCommit).toBe("5284fb59029a88f0bcba2afcb0d3805396da6c24");
    expect(sepoliaR14.openGate).toBe("0x268345c4d440220e27CEAF8dc682c19449a36846");
  });

  it("renders an isolated opt-in without changing the default instance or ABI owner", async () => {
    const generator = await import(new URL("../scripts/instances.mjs", import.meta.url).href) as {
      readonly INSTANCES: readonly { readonly name: string; readonly record: string; readonly recordCommit: string; readonly flows?: string }[];
      readonly indexText: (defaults: readonly { readonly name: string; readonly record: string; readonly recordCommit: string; readonly flows?: string }[], optIns: readonly { readonly name: string; readonly record: string; readonly recordCommit: string; readonly flows?: string }[]) => string;
    };
    const base = generator.INSTANCES[0];
    if (!base) throw new Error("The generator has no default instance to test");
    const rendered = generator.indexText(generator.INSTANCES, [{ ...base, name: "sepolia-r13-isolated" }]);
    expect(rendered).toContain('export const sepoliaR13Isolated: StreamInstance');
    expect(rendered).toContain('optInInstances: Readonly<Record<string, StreamInstance>> = { "sepolia-r13-isolated": sepoliaR13Isolated }');
    expect(rendered).toContain('instances: Readonly<Record<string, StreamInstance>> = { "sepolia-r13": sepoliaR13 }');
    expect(rendered).toContain('latestInstance: StreamInstance = sepoliaR13;');
    expect(() => generator.indexText(generator.INSTANCES, [base])).toThrow(/unique/);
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
