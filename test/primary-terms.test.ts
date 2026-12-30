// SPDX-License-Identifier: Apache-2.0
import { concatHex, encodeAbiParameters, type Address, type Hex } from "viem";
import { describe, expect, it } from "vitest";

import { buildCreatorItem, buildItem } from "../src/items.js";
import { DENOMINATOR } from "../src/constants.js";
import { itemHash } from "../src/hashing/items.js";
import { assertPrimaryTermsSupported, decodePrimaryTerms, encodePrimaryTerms, previewPrimaryProceeds, PRIMARY_TERMS_TAG } from "../src/primaryTerms.js";
import { acceptPackage, openCuratedEditionSale, signMove, startCuratedSale } from "../src/actions/curated.js";
import { approveIndependentItem, openIndependentEditionSale, signIndependentConsent, startIndependentSale } from "../src/actions/independent.js";
import type { StreamClients } from "../src/actions/shared.js";
import { sepoliaR14 } from "../src/generated/instances.js";
import type { Payee } from "../src/types.js";
import { instance, vectors } from "./helpers/instance.js";

const creator = vectors.independent.artist as Address;
const hash = (byte: string): Hex => `0x${byte.repeat(32)}`;
const draft = {
  creator,
  creatorId: BigInt(creator),
  collectionId: 2n,
  primary: { fileId: hash("11"), sha256: hash("22") },
  recordFileId: hash("33"),
  license: { spdxId: "CC0-1.0", textFileId: hash("44") },
} as const;

describe("signed primary terms", () => {
  it("keeps untagged adapter bytes as legacy data and rejects malformed tagged bytes", () => {
    expect(decodePrimaryTerms("0x1234", "curated")).toEqual({ kind: "legacy", adapterParams: "0x1234" });
    expect(() => decodePrimaryTerms(PRIMARY_TERMS_TAG, "curated")).toThrow(/canonical ABI/);
    const valid = encodePrimaryTerms("curated", 25_000, "0x1234");
    expect(decodePrimaryTerms(valid, "curated")).toEqual({ kind: "signed", primaryNetworkShare: 25_000, adapterParams: "0x1234" });
    expect(() => decodePrimaryTerms(concatHex([valid, "0x00"]), "curated")).toThrow(/canonical ABI/);
    const belowMinimum = encodeAbiParameters([{ type: "bytes32" }, { type: "uint32" }, { type: "bytes" }], [PRIMARY_TERMS_TAG, 9_999, "0x"]);
    expect(() => decodePrimaryTerms(belowMinimum, "independent")).toThrow(/10000/);
    expect(() => encodePrimaryTerms("curated", 24_999)).toThrow(/25000/);
    expect(() => encodePrimaryTerms("other" as "curated", 25_000)).toThrow(/curated or independent/);
    expect(decodePrimaryTerms(encodePrimaryTerms("independent", DENOMINATOR), "independent")).toMatchObject({ primaryNetworkShare: DENOMINATOR });
  });

  it("places the choice in the signed item and leaves the historical builder unchanged", () => {
    const old = buildItem(instance.protocol, { ...draft, artist: creator, artistId: BigInt(creator) });
    expect(old.item.sale.params).toBe("0x");
    const signed = buildCreatorItem(instance.protocol, { ...draft, product: "curated", primaryNetworkShare: 25_000, edition: { maxCount: 10 } });
    expect(decodePrimaryTerms(signed.item.sale.params, "curated")).toMatchObject({ primaryNetworkShare: 25_000 });
    expect(signed.item.edition.params).toBe("0x");
    expect(itemHash(instance.protocol, signed.item)).not.toBe(itemHash(instance.protocol, old.item));
    expect(itemHash(instance.protocol, old.item)).toBe(itemHash(instance.protocol, buildItem(instance.protocol, { ...draft, artist: creator, artistId: BigInt(creator) }).item));
    expect(() => buildCreatorItem(instance.protocol, { ...draft, product: "curated", primaryNetworkShare: 25_000, saleAdapterParams: "0x12" })).toThrow(/no sale adapter params/);
  });

  it("builds Independent minimum and full network choices for edition masters", () => {
    const minimum = buildCreatorItem(instance.protocol, { ...draft, product: "independent", primaryNetworkShare: 10_000, edition: { maxCount: 5 } });
    expect(decodePrimaryTerms(minimum.item.sale.params, "independent")).toMatchObject({ kind: "signed", primaryNetworkShare: 10_000 });
    expect(minimum.item.edition.params).toBe("0x");
    const full = buildCreatorItem(instance.protocol, { ...draft, product: "independent", primaryNetworkShare: 100_000, edition: { maxCount: 5 } });
    expect(decodePrimaryTerms(full.item.sale.params, "independent")).toMatchObject({ primaryNetworkShare: 100_000 });
    expect(full.item.edition.params).toBe("0x");
    expect(() => buildCreatorItem(instance.protocol, { ...draft, product: "independent", primaryNetworkShare: 9_999 })).toThrow(/10000/);
    expect(() => buildCreatorItem(instance.protocol, { ...draft, creatorId: BigInt(creator) + 1n, product: "independent", primaryNetworkShare: 10_000 })).toThrow(/first party/);
  });

  it("uses only the paid price and cumulative creator-vault entitlement floors", () => {
    const payees: Payee[] = [
      { artistId: 1n, account: "0x0000000000000000000000000000000000000000", share: 50_000 },
      { artistId: 2n, account: "0x0000000000000000000000000000000000000000", share: 50_000 },
    ];
    const first = previewPrimaryProceeds(5n, 25_000, payees);
    expect(first).toMatchObject({ creatorAmount: 3n, networkAmount: 2n, creatorVaultDustChange: 1n });
    expect(first.creatorPayees.map((entry) => entry.amount)).toEqual([1n, 1n]);
    const next = previewPrimaryProceeds(5n, 25_000, payees, 3n);
    expect(next.creatorPayees.map((entry) => entry.amount)).toEqual([2n, 2n]);
    expect(next.creatorVaultDustChange).toBe(-1n);
    expect(previewPrimaryProceeds(7n, 100_000, payees)).toMatchObject({ creatorAmount: 0n, networkAmount: 7n });
    expect(() => previewPrimaryProceeds(-1n, 25_000, payees)).toThrow(/nonnegative/);
  });

  it("keeps historical hashing available while refusing tagged submission on r13", async () => {
    const legacy = buildItem(instance.protocol, { ...draft, artist: creator, artistId: BigInt(creator) }).item;
    const curated = buildCreatorItem(instance.protocol, { ...draft, product: "curated", primaryNetworkShare: 25_000, edition: { maxCount: 5 } });
    const independent = buildCreatorItem(instance.protocol, { ...draft, product: "independent", primaryNetworkShare: 10_000, edition: { maxCount: 5 } });
    expect(instance.capabilities?.primarySaleTermsV1).toBe(false);
    expect(() => { assertPrimaryTermsSupported(instance, legacy); }).not.toThrow();
    expect(itemHash(instance.protocol, curated.item)).toMatch(/^0x[0-9a-f]{64}$/);
    expect(decodePrimaryTerms(curated.item.sale.params, "curated")).toMatchObject({ kind: "signed", primaryNetworkShare: 25_000 });
    expect(() => { assertPrimaryTermsSupported(instance, curated.item); }).toThrow(/does not support signed primary/);
    expect(() => { assertPrimaryTermsSupported(instance, { ...curated.item, sale: { ...curated.item.sale, params: PRIMARY_TERMS_TAG } }); }).toThrow(/does not support signed primary/);
    expect(() => { assertPrimaryTermsSupported(sepoliaR14, curated.item); }).not.toThrow();
    expect(() => { assertPrimaryTermsSupported(sepoliaR14, independent.item); }).not.toThrow();

    const clients = new Proxy({} as StreamClients, { get: () => { throw new Error("RPC or wallet accessed before the capability check"); } });
    const packageRoot = hash("55");
    const actions: readonly { readonly name: string; readonly run: () => Promise<unknown> }[] = [
      { name: "acceptPackage", run: () => acceptPackage(clients, instance, { packageRoot, items: [{ item: curated.item, proof: [] }] }) },
      { name: "signMove", run: () => signMove(clients, instance, { packageRoot, item: curated.item, proof: [] }) },
      { name: "startCuratedSale", run: () => startCuratedSale(clients, instance, { packageRoot, item: curated.item, proof: [], media: curated.media }) },
      { name: "openCuratedEditionSale", run: () => openCuratedEditionSale(clients, instance, { tokenId: 1n, item: curated.item, packageRoot, proof: [] }) },
      { name: "approveIndependentItem", run: () => approveIndependentItem(clients, instance, { token: creator, item: independent.item, royaltyRate: 5_000 }) },
      { name: "signIndependentConsent", run: () => signIndependentConsent(clients, instance, { token: creator, item: independent.item, royaltyRate: 5_000 }) },
      { name: "startIndependentSale", run: () => startIndependentSale(clients, instance, { token: creator, item: independent.item, media: independent.media }) },
      { name: "openIndependentEditionSale", run: () => openIndependentEditionSale(clients, instance, { editions: creator, tokenId: 1n, item: independent.item }) },
    ];
    for (const action of actions) await expect(action.run(), action.name).rejects.toThrow(/does not support signed primary/);
  });
});
