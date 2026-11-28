// SPDX-License-Identifier: Apache-2.0
import { createPublicClient, hashTypedData, http, keccak256, toBytes, zeroAddress, type Address, type Hex } from "viem";
import { sepolia } from "viem/chains";
import { describe, expect, it } from "vitest";

import { accountsAbi } from "../../src/generated/abis/Accounts.js";
import { contentStoreAbi } from "../../src/generated/abis/ContentStore.js";
import { eip712CurationVerifierAbi } from "../../src/generated/abis/Eip712CurationVerifier.js";
import { englishAuctionAbi } from "../../src/generated/abis/EnglishAuction.js";
import { independentStreamRegistryAbi } from "../../src/generated/abis/IndependentStreamRegistry.js";
import { packageRegistryAbi } from "../../src/generated/abis/PackageRegistry.js";
import { sepoliaOpenGateAbi } from "../../src/generated/abis/SepoliaOpenGate.js";
import { splitLedgerAbi } from "../../src/generated/abis/SplitLedger.js";
import { statementLogAbi } from "../../src/generated/abis/StatementLog.js";
import { stream6529Abi } from "../../src/generated/abis/Stream6529.js";
import { uniformEditionAuctionAbi } from "../../src/generated/abis/UniformEditionAuction.js";
import { workRulesAbi } from "../../src/generated/abis/WorkRules.js";
import {
  INDEPENDENT_FORM,
  SLOT_RENDERER,
  STATEMENT_ROLE,
  artistRegistrationTypedData,
  buildItem,
  cc0License,
  consentTypedData,
  fetchWorkFile,
  identityChangeTypedData,
  itemHash,
  itemLeaf,
  listingSubject,
  manifestId,
  mediaHash,
  moveToStreamTypedData,
  packageAcceptanceTypedData,
  packageApprovalTypedData,
  readNetwork,
  readRoyaltyVault,
  readSplit,
  readStatements,
  readTokenMetadata,
  readWork,
  readWorkItem,
  readWorks,
  royaltyPayees,
  readWorkPage,
  releaseAuthorizationTypedData,
  replacementAcceptanceTypedData,
  saleId,
  sepoliaR9,
  signingDomains,
  statementAuthorizationTypedData,
  statementSubjectKey,
  workStateHash,
} from "../../src/index.js";

/**
 * Read-only checks against the deployed Sepolia r9 contracts: each digest this library
 * computes equals what the contract's own view function answers, and a real work verifies.
 * Not part of CI (it needs an RPC):
 *
 *   npm run test:live
 */
const instance = sepoliaR9;
const protocol = instance.protocol;
const client = createPublicClient({
  chain: sepolia,
  transport: http(process.env["SEPOLIA_RPC_URL"] ?? "https://ethereum-sepolia-rpc.publicnode.com"),
  batch: { multicall: true },
});
const domains = signingDomains(instance);
const a = instance.addresses;
const wallet: Address = "0x1e6078F7d688591823f77B0c1104D66aE1A442B5";
const other: Address = "0x8ad6488f23176914FA2B43ccfd4FA99B07d50fa7";
const h = (label: string): Hex => keccak256(toBytes(label));
const identity = { root: other, payout: wallet, profileId: h("profile"), profileDocHash: h("document") };

describe("digests against r9's own view functions", () => {
  it("every contract code hash is deployed code, on Sepolia", async () => {
    expect(await client.getChainId()).toBe(instance.chainId);
    for (const address of [...Object.values(a), instance.openGate ?? zeroAddress]) {
      expect((await client.getCode({ address }))?.length ?? 0, address).toBeGreaterThan(2);
    }
  });

  it("PackageRegistry: acceptanceDigest and moveDigest", async () => {
    const acceptance = { account: wallet, profileId: h("p"), profileDocHash: h("d"), deadline: 1_900_000_000n };
    expect(hashTypedData(packageAcceptanceTypedData(domains.packageRegistry, h("root"), acceptance))).toBe(
      await client.readContract({ address: a.packageRegistry, abi: packageRegistryAbi, functionName: "acceptanceDigest", args: [h("root"), acceptance] })
    );
    const move = { packageRoot: h("root"), itemHash: h("item"), nonce: 12_345n, deadline: 1_900_000_001n };
    expect(hashTypedData(moveToStreamTypedData(domains.packageRegistry, move))).toBe(
      await client.readContract({
        address: a.packageRegistry,
        abi: packageRegistryAbi,
        functionName: "moveDigest",
        args: [move.packageRoot, move.itemHash, move.nonce, move.deadline],
      })
    );
  });

  it("Eip712CurationVerifier: approvalDigest", async () => {
    const approval = { packageRoot: h("root"), evidenceHash: h("evidence"), signerEpoch: 7n };
    expect(hashTypedData(packageApprovalTypedData(domains.curationVerifier, approval))).toBe(
      await client.readContract({
        address: a.curationVerifier,
        abi: eip712CurationVerifierAbi,
        functionName: "approvalDigest",
        args: [approval.packageRoot, approval.evidenceHash, approval.signerEpoch],
      })
    );
  });

  it("Accounts: registrationDigest, consentDigest, changeDigest, replacementDigest", async () => {
    const accounts = { address: a.accounts, abi: accountsAbi } as const;
    const registration = { account: wallet, profileId: h("p"), profileDocHash: h("d"), deadline: 1_900_000_000n };
    expect(hashTypedData(artistRegistrationTypedData(domains.accounts, registration))).toBe(
      await client.readContract({
        ...accounts,
        functionName: "registrationDigest",
        args: [registration.account, registration.profileId, registration.profileDocHash, registration.deadline],
      })
    );
    expect(hashTypedData(consentTypedData(domains.accounts, { subject: a.independentRegistry, what: h("what") }))).toBe(
      await client.readContract({ ...accounts, functionName: "consentDigest", args: [a.independentRegistry, h("what")] })
    );
    expect(hashTypedData(identityChangeTypedData(domains.accounts, { artistId: 99n, next: identity, nonce: 4n, deadline: 1_900_000_000n }))).toBe(
      await client.readContract({ ...accounts, functionName: "changeDigest", args: [99n, identity, 4n, 1_900_000_000n] })
    );
    expect(
      hashTypedData(replacementAcceptanceTypedData(domains.accounts, { artistId: 99n, next: identity, evidenceHash: h("e"), deadline: 1_900_000_000n }))
    ).toBe(await client.readContract({ ...accounts, functionName: "replacementDigest", args: [99n, identity, h("e"), 1_900_000_000n] }));
  });

  it("SplitLedger: releaseDigest", async () => {
    const authorization = {
      wallet: other,
      asset: zeroAddress,
      payee: 1n,
      account: wallet,
      recipient: other,
      amount: 2n ** 256n - 1n,
      nonce: 9n,
      deadline: 1_900_000_000n,
    };
    expect(hashTypedData(releaseAuthorizationTypedData(domains.splitLedger, authorization))).toBe(
      await client.readContract({ address: a.splitLedger, abi: splitLedgerAbi, functionName: "releaseDigest", args: [authorization] })
    );
  });

  it("StatementLog: authorizationDigest and subjectKey", async () => {
    const statement = {
      token: a.stream,
      id: 2n,
      kind: h("kind"),
      schema: h("schema"),
      content: { algorithm: 2, digest: h("content") },
      uri: "ar://0123456789012345678901234567890123456789012",
      fileId: h("file"),
      supersedes: h("older"),
    };
    expect(
      hashTypedData(
        statementAuthorizationTypedData(domains.statementLog, { role: STATEMENT_ROLE.OWNER, signer: wallet, nonce: 3n, deadline: 1_900_000_000n, statement })
      )
    ).toBe(
      await client.readContract({
        address: a.statementLog,
        abi: statementLogAbi,
        functionName: "authorizationDigest",
        args: [STATEMENT_ROLE.OWNER, statement, wallet, 3n, 1_900_000_000n],
      })
    );
    expect(statementSubjectKey(a.stream, 2n)).toBe(
      await client.readContract({ address: a.statementLog, abi: statementLogAbi, functionName: "subjectKey", args: [a.stream, 2n] })
    );
  });

  it("the pure helpers: listingSubject, manifestId, saleIdOf on both auctions", async () => {
    const terms = { token: other, form: INDEPENDENT_FORM.ERC1155, partner: wallet, feeShare: 10_000, deadline: 1_900_000_000n };
    expect(listingSubject(protocol, terms)).toBe(
      await client.readContract({
        address: a.independentRegistry,
        abi: independentStreamRegistryAbi,
        functionName: "listingSubject",
        args: [terms.token, terms.form, terms.partner, terms.feeShare, terms.deadline],
      })
    );
    const manifest = { chunkHashes: [h("a"), h("b")], length: 30_000n, encoding: 2, mimeType: "image/png", sha256: h("sha") };
    expect(manifestId(manifest)).toBe(
      await client.readContract({
        address: a.contentStore,
        abi: contentStoreAbi,
        functionName: "manifestId",
        args: [manifest.chunkHashes, manifest.length, manifest.encoding, manifest.mimeType, manifest.sha256],
      })
    );
    expect(saleId(a.stream, 2n)).toBe(
      await client.readContract({ address: a.englishAuction, abi: englishAuctionAbi, functionName: "saleIdOf", args: [a.stream, 2n] })
    );
    expect(saleId(a.streamEditions, 2n)).toBe(
      await client.readContract({ address: a.editionAuction, abi: uniformEditionAuctionAbi, functionName: "saleIdOf", args: [a.streamEditions, 2n] })
    );
  });

  it("the gate's oneItemPackage and mediaHashOf agree with the local hashes", async () => {
    const gate = instance.openGate;
    if (!gate) throw new Error("r9 has a gate");
    const { item, media } = buildItem(protocol, {
      artist: wallet,
      artistId: BigInt(wallet),
      collectionId: 2n,
      primary: { fileId: h("file"), sha256: h("sha") },
      otherMedia: [{ fileId: h("preview"), sha256Hash: h("preview sha"), role: 1 }],
      recordFileId: h("record"),
      license: cc0License(h("cc0")),
      edition: { maxCount: 5 },
    });
    const [gateItemHash, gateRoot] = await client.readContract({ address: gate, abi: sepoliaOpenGateAbi, functionName: "oneItemPackage", args: [item] });
    expect(itemHash(protocol, item)).toBe(gateItemHash);
    expect(itemLeaf(itemHash(protocol, item))).toBe(gateRoot);
    expect(mediaHash(protocol, media)).toBe(await client.readContract({ address: gate, abi: sepoliaOpenGateAbi, functionName: "mediaHashOf", args: [media] }));
  });
});

describe("a real work on r9 (Stream6529 token 2)", () => {
  const ref = { tokenId: 2n };

  it("its item is found and hashes to what the token stores", async () => {
    const [work, found] = await Promise.all([readWork(client, instance, ref), readWorkItem(client, instance, ref)]);
    expect(found).not.toBeNull();
    if (!found) return;
    expect(itemHash(protocol, found.item)).toBe(work.itemHash);
    expect(found.media?.[0]?.sha256Hash).toBe(found.item.contentHash);
    expect(await client.readContract({ address: a.stream, abi: stream6529Abi, functionName: "tokenOfContent", args: [found.item.contentHash] })).toBe(2n);
  });

  it("its state hash is the one WorkRules answers", async () => {
    const work = await readWork(client, instance, ref);
    const [version, renderer, expected] = await Promise.all([
      client.readContract({ address: a.workRules, abi: workRulesAbi, functionName: "versionOf", args: [a.stream, 2n] }),
      client.readContract({ address: a.stream, abi: stream6529Abi, functionName: "moduleOf", args: [SLOT_RENDERER] }),
      client.readContract({ address: a.workRules, abi: workRulesAbi, functionName: "workStateHash", args: [a.stream, 2n] }),
    ]);
    expect(
      workStateHash(protocol, {
        rules: a.workRules,
        token: a.stream,
        tokenId: 2n,
        version,
        recordFileId: work.record.recordFileId,
        licenseId: work.license?.spdxId ?? "",
        licenseTextFileId: work.license?.textFileId ?? "0x",
        royaltyRate: work.royalty.rate,
        renderer: work.record.finalized ? work.record.renderer : renderer,
      })
    ).toBe(expected);
  });

  it("readWorkPage gives the whole page, every check holding", async () => {
    const page = await readWorkPage(client, instance, ref, { fetchFiles: "all" });
    expect(page.checks).toEqual({ itemMatchesToken: true, contentMatchesPrimaryFile: true, filesMatchItem: true, splitMatchesMint: true, filesVerified: true });
    expect(page.files.every((file) => file.check.status === "verified" && file.bytes !== null)).toBe(true);
    expect(page.record.json).toMatchObject({ name: "Meridian" });
    expect(page.work.firstSale).toBe("sold");
    expect(page.sale.state).toBe("settled");
    expect(page.editionSale?.status).toBe("settled");
    expect(page.split?.payees).toHaveLength(1);
    expect(page.parties[0]).toMatchObject({ lead: true });
    expect(page.sources.record.address).toBe(a.workFacts);
    expect(page.filesFetched).toEqual({ verified: 2, total: 2 });
    expect(page.files[0]?.display).toMatchObject({ kind: "svg", active: true });
    expect(page.record.parsed).toMatchObject({ name: "Meridian", year: 2026, artists: ["Stream QA Artist"] });
    // CC0 is never left, although the contract's lock flag is not set for it.
    expect(page.license).toMatchObject({ spdxId: "CC0-1.0", locked: false, canChange: false });
    expect(page.metadata?.json).toMatchObject({ name: "Meridian" });
    // The creator capped the edition at 5; the sale sold 3 and sealed it there.
    expect(page.edition).toMatchObject({ exists: true, cap: 5, minted: 3, maxSupply: 3, sealedMaximum: 3, supplySealed: true });
    // A payee named by artist ID names no address of its own: who is paid is `paidTo`.
    expect(page.split?.payees[0]).toMatchObject({ kind: "artist", account: null, releasableBy: "payoutAddress", paidTo: page.work.artist?.payout, payoutAddress: page.work.artist?.payout });
    expect(page.split?.payees[0]?.listed).toEqual(page.item?.payees[0]);
    // The item of a work whose record is not open comes from a transaction, and the source says which.
    const source = page.sources.item;
    expect(source.kind === "transaction" ? source.transactionHash : source.kind).toBe(page.item && page.work.record.opened ? "contract" : (page.mint?.transactionHash ?? "contract"));
    expect(page.royaltyVault?.receiver).toBe(page.work.royalty.receiver);
  });

  it("readWorkPage says 'not checked', not 'verified', when nothing was fetched", async () => {
    const page = await readWorkPage(client, instance, ref, { fetchFiles: "none", fetchRecord: false });
    expect(page.checks.filesVerified).toBeNull();
    expect(page.filesFetched).toEqual({ verified: 0, total: 2 });
    expect(page.checks.filesMatchItem).toBe(true);
    const primaryOnly = await readWorkPage(client, instance, ref);
    expect(primaryOnly.checks.filesVerified).toBe(true);
  });

  it("the royalty vault is a second vault: the seller vault and the network's fee recipient", async () => {
    const [vault, work, found] = await Promise.all([readRoyaltyVault(client, instance, ref), readWork(client, instance, ref), readWorkItem(client, instance, ref)]);
    expect(vault.receiver).toBe(work.royalty.receiver);
    const seller = (await readSplit(client, instance, found?.item.payees ?? [])).wallet;
    expect(vault.receiver).not.toBe(seller);
    expect(vault.sellerShare?.account).toBe(seller);
    expect(vault.split?.payees.map((payee) => payee.share).sort()).toEqual([25_000, 75_000]);
    const economics = (await readNetwork(client, instance)).economics.find((entry) => entry.product === "stream");
    expect(royaltyPayees(seller, economics?.feeRecipient ?? seller, economics?.feeShare ?? 0)).toEqual(
      vault.split?.payees.map((payee) => payee.listed)
    );
  });

  it("works can be listed by contract, collection and artist; metadata and statements read", async () => {
    const all = await readWorks(client, instance);
    expect(all.length).toBeGreaterThanOrEqual(2);
    const second = all.find((work) => work.tokenId === 2n);
    expect(second).toMatchObject({ kind: 1, collectionId: 2n });
    expect((await readWorks(client, instance, { collectionId: 2n })).every((work) => work.collectionId === 2n)).toBe(true);
    expect((await readWorks(client, instance, { artistId: second?.artistId ?? 0n })).map((work) => work.tokenId)).toContain(2n);
    const metadata = await readTokenMetadata(client, instance, ref);
    expect(metadata?.uri.startsWith("data:application/json")).toBe(true);
    expect(metadata?.recordStatus).toBeNull();
    expect(await readTokenMetadata(client, instance, { tokenId: 10n ** 12n })).toBeNull();
    const statements = await readStatements(client, instance, { token: a.stream, id: 2n });
    expect(statements.complete).toBe(true);
    expect(statements.entries).toHaveLength(statements.count);
  });

  it("readNetwork: the governance on chain is the genesis table, and the gate holds its two roles", async () => {
    const state = await readNetwork(client, instance);
    expect(state.networkUnchanged).toBe(true);
    expect(state.functions.length).toBeGreaterThan(100);
    expect(state.functions.filter((entry) => !entry.unchanged)).toEqual([]);
    expect(state.settings.every((setting) => setting.now !== null)).toBe(true);
    expect(state.modules.find((slot) => slot.on === "StreamDirectory6529" && slot.slot === "ACCOUNTS")?.module).toBe(a.accounts);
    const holds = (role: string) => state.roles.find((entry) => entry.name === role)?.holders.map((holder) => holder.account) ?? [];
    expect(holds("NETWORK")).toEqual([instance.network]);
    expect(holds("CURATION_SIGNER")).toContain(instance.openGate);
    expect(holds("PLATFORM")).toContain(instance.openGate);
    expect(state.minters).toEqual({ englishAuctionOnStream: true, editionAuctionOnEditions: true });
  });

  it("its primary file is fetched from the chain and verified", async () => {
    const file = await fetchWorkFile(client, instance, ref);
    expect(file.source).toBe("onchain");
    expect(file.bytes.length).toBeGreaterThan(0);
  });
});
