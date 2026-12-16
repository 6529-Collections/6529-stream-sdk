// SPDX-License-Identifier: Apache-2.0
import { createPublicClient, hashTypedData, keccak256, parseEther, toBytes, zeroAddress, type Address, type Hex } from "viem";
import { sepolia } from "viem/chains";
import { describe, expect, it } from "vitest";

import { accessManagerAbi } from "../../src/generated/abis/AccessManager.js";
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
import { streamEditions6529Abi } from "../../src/generated/abis/StreamEditions6529.js";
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
  ITEM_KIND,
  itemHash,
  itemLeaf,
  listingSubject,
  manifestId,
  mediaHash,
  moveToStreamTypedData,
  packageAcceptanceTypedData,
  packageApprovalTypedData,
  readEdition,
  readIndependentApproval,
  readNetwork,
  readRoleGrants,
  readSale,
  readSaleTerms,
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
  signingDomains,
  statementAuthorizationTypedData,
  statementSubjectKey,
  workStateHash,
} from "../../src/index.js";
import { sepoliaTransport } from "../../examples/rpc.js";
import { SAMPLE_TOKEN_ID } from "../../examples/sample.js";
import { instance } from "../helpers/instance.js";

/**
 * Read-only checks against the deployed contracts of one Sepolia instance: each digest this
 * library computes equals what the contract's own view function answers, and a real work
 * verifies. vitest.live.config.ts runs the file once for each instance of the library. Not
 * part of CI (it needs an RPC):
 *
 *   npm run test:live
 */
/** The work the checks read on each instance when none is named. The newest instance's is the examples' sample. */
const SAMPLE_TOKEN: Record<string, bigint> = { "sepolia-r13": SAMPLE_TOKEN_ID };
const sampleTokenId = SAMPLE_TOKEN[instance.name];
if (sampleTokenId === undefined) throw new Error(`test/live/instance.test.ts names no sample work for ${instance.name}`);
const protocol = instance.protocol;
const client = createPublicClient({
  chain: sepolia,
  transport: sepoliaTransport(),
  batch: { multicall: true },
});
const domains = signingDomains(instance);
const a = instance.addresses;
const wallet: Address = "0x1e6078F7d688591823f77B0c1104D66aE1A442B5";
const other: Address = "0x8ad6488f23176914FA2B43ccfd4FA99B07d50fa7";
const h = (label: string): Hex => keccak256(toBytes(label));
const identity = { root: other, payout: wallet, profileId: h("profile"), profileDocHash: h("document") };

describe(`digests against the view functions of ${instance.name}`, () => {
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
    if (!gate) throw new Error(`${instance.name} has a gate`);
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

/**
 * The work the checks below read: the instance's sample work, or the token `STREAM_LIVE_TOKEN`
 * names. A token id names another work on each instance, so set it together with
 * `--project <instance name>`. The checks are derived from the work's own state, so they hold
 * for a work whose file cannot be fetched too. What the documents say about the sample work
 * itself is checked first.
 */
describe(`a real work on ${instance.name}`, () => {
  const tokenId = process.env["STREAM_LIVE_TOKEN"] ? BigInt(process.env["STREAM_LIVE_TOKEN"]) : sampleTokenId;
  const ref = { tokenId };
  const allChecks = { itemMatchesToken: true, contentMatchesPrimaryFile: true, filesMatchItem: true, splitMatchesMint: true, filesVerified: true };
  const svgOnChain = { mimeType: "image/svg+xml", onChain: true, check: { status: "verified", source: "onchain" }, display: { kind: "svg" } };

  // r13's sample is the work the README's first example and examples/sample.ts name.
  it.runIf(instance.name === "sepolia-r13")("the sample work of r13 is what the README and examples/sample.ts say it is", async () => {
    const page = await readWorkPage(client, instance, { tokenId: sampleTokenId }, { fetchFiles: "all" });
    expect(page.record.parsed).toMatchObject({ name: "Harbor Lights", artists: ["Mara Lindqvist"] });
    expect(page.work).toMatchObject({ kind: ITEM_KIND.ORIGINAL, curated: true, collection: { id: 1n, name: "Sepolia Test Works" } });
    // It verifies in full: every check, and the art's bytes from the chain.
    expect(page.checks).toEqual(allChecks);
    expect(page.files).toHaveLength(1);
    expect(page.files[0]).toMatchObject(svgOnChain);
    expect(page.files[0]?.bytes?.length).toBe(4425);
    // It is a 1/1 with no edition, sold in a 24-hour sale that took two bids in its first minutes.
    expect(page.edition).toBeNull();
    expect(page.editionSale).toBeNull();
    expect(page.sale.config.duration).toBe(86_400);
    expect(page.sale.bid).toBeGreaterThanOrEqual(parseEther("0.0525"));
    expect(page.saleHistory?.bids.length).toBeGreaterThanOrEqual(2);
    expect(page.saleHistory?.bids.at(-1)).toMatchObject({ amount: parseEther("0.05"), blockNumber: 12_339_940n });
    // The sale ends on 16 December 2026 (later if a late bid extends it), and anyone can then
    // settle it. Until that settlement the token records no first sale; after it, a sale to the top bidder.
    if (page.sale.state === "settled") {
      // The buyer is the top bidder. The buyer can move the token later, so the owner is not compared.
      expect(page.work.firstSale).toBe("sold");
      expect(page.sale.bidder).not.toBeNull();
      expect(page.saleHistory?.settlement).toMatchObject({ buyer: page.sale.bidder, price: page.sale.bid });
    } else {
      expect(["active", "ended"]).toContain(page.sale.state);
      expect(page.work).toMatchObject({ firstSale: "none", owner: a.englishAuction });
      expect(page.saleHistory?.settlement).toBeNull();
    }
  });

  it("its item is found and hashes to what the token stores", async () => {
    const [work, found] = await Promise.all([readWork(client, instance, ref), readWorkItem(client, instance, ref)]);
    expect(found).not.toBeNull();
    if (!found) return;
    expect(itemHash(protocol, found.item)).toBe(work.itemHash);
    expect(found.media?.[0]?.sha256Hash).toBe(found.item.contentHash);
    expect(await client.readContract({ address: a.stream, abi: stream6529Abi, functionName: "tokenOfContent", args: [found.item.contentHash] })).toBe(tokenId);
  });

  it("its state hash is the one WorkRules answers", async () => {
    const work = await readWork(client, instance, ref);
    const [version, renderer, expected] = await Promise.all([
      client.readContract({ address: a.workRules, abi: workRulesAbi, functionName: "versionOf", args: [a.stream, tokenId] }),
      client.readContract({ address: a.stream, abi: stream6529Abi, functionName: "moduleOf", args: [SLOT_RENDERER] }),
      client.readContract({ address: a.workRules, abi: workRulesAbi, functionName: "workStateHash", args: [a.stream, tokenId] }),
    ]);
    expect(
      workStateHash(protocol, {
        rules: a.workRules,
        token: a.stream,
        tokenId,
        version,
        recordFileId: work.record.recordFileId,
        licenseId: work.license?.spdxId ?? "",
        licenseTextFileId: work.license?.textFileId ?? "0x",
        royaltyRate: work.royalty.rate,
        renderer: work.record.finalized ? work.record.renderer : renderer,
      })
    ).toBe(expected);
  });

  it("readWorkPage gives the whole page: every check that can hold holds, and a file that cannot be fetched is not called verified", async () => {
    const page = await readWorkPage(client, instance, ref, { fetchFiles: "all" });
    expect(page.checks).toMatchObject({ itemMatchesToken: true, contentMatchesPrimaryFile: true, filesMatchItem: true, splitMatchesMint: true });
    // The record is stored on chain and verifies; it and the token's metadata name the work alike.
    expect(page.record.check.status).toBe("verified");
    expect(page.record.parsed?.name?.length ?? 0).toBeGreaterThan(0);
    expect(page.metadata?.json).toMatchObject({ name: page.record.parsed?.name });
    // No file is ever a mismatch; one that is fetched is verified and has bytes, one that is not has none.
    expect(page.files.length).toBeGreaterThan(0);
    for (const file of page.files) {
      expect(file.check.status).not.toBe("mismatch");
      expect(file.bytes !== null).toBe(file.check.status === "verified");
      expect(file.display.kind.length).toBeGreaterThan(0);
    }
    const verified = page.files.filter((file) => file.check.status === "verified").length;
    expect(page.filesFetched).toEqual({ verified: verified + 1, total: page.files.length + 1 });
    expect(page.checks.filesVerified).toBe(verified === page.files.length);
    // The sale and the token agree.
    expect(["none", "sold", "unsold", "rescued"]).toContain(page.work.firstSale);
    expect(page.work.firstSale === "none").toBe(["active", "paused", "ended"].includes(page.sale.state));
    if (page.sale.bidder === null) expect(page.sale.bid).toBe(0n);
    expect(page.parties[0]).toMatchObject({ lead: true });
    expect(page.sources.record).toMatchObject({ kind: "contract", address: a.workFacts });
    // CC0 is never left, although the contract's lock flag is not set for it.
    if (page.license?.spdxId === "CC0-1.0") expect(page.license).toMatchObject({ locked: false, canChange: false });
    // A payee named by artist ID names no address of its own: who is paid is `paidTo`.
    const payees = page.split?.payees ?? [];
    expect(payees.length).toBe(page.item?.payees.length);
    for (const payee of payees) {
      expect(payee.listed).toEqual(page.item?.payees[payee.index]);
      if (payee.kind === "artist") expect(payee).toMatchObject({ account: null, releasableBy: "payoutAddress" });
      else expect(payee).toMatchObject({ account: payee.paidTo, releasableBy: "anyone" });
    }
    if (payees[0]?.artistId === page.work.artistId) expect(payees[0].paidTo).toBe(page.work.artist?.payout);
    // The item comes from the record's event when the record is open, else from the start transaction.
    const source = page.sources.item;
    if (source.kind === "transaction") expect(source.transactionHash).toBe(page.mint?.transactionHash);
    else expect(page.work.record.opened).toBe(true);
    expect(page.royaltyVault?.receiver).toBe(page.work.royalty.receiver);
    // An edition reports three separate numbers, and the sealed maximum is never below the count.
    if (page.edition?.exists) {
      expect(page.edition.sealedMaximum === null).toBe(!page.edition.supplySealed);
      if (page.edition.sealedMaximum !== null) expect(page.edition.minted).toBeLessThanOrEqual(page.edition.sealedMaximum);
    }
  });

  it("readWorkPage says 'not checked', not 'verified', when nothing was fetched", async () => {
    const page = await readWorkPage(client, instance, ref, { fetchFiles: "none", fetchRecord: false });
    expect(page.checks.filesVerified).toBeNull();
    expect(page.filesFetched).toEqual({ verified: 0, total: page.files.length + 1 });
    expect(page.checks.filesMatchItem).toBe(true);
    expect(page.files.every((file) => file.check.status === "notFetched" && file.bytes === null)).toBe(true);
  });

  it("the royalty vault is a second vault: the seller vault and the network's fee recipient", async () => {
    const [vault, work, found] = await Promise.all([readRoyaltyVault(client, instance, ref), readWork(client, instance, ref), readWorkItem(client, instance, ref)]);
    expect(vault.receiver).toBe(work.royalty.receiver);
    const seller = (await readSplit(client, instance, found?.item.payees ?? [])).wallet;
    expect(vault.receiver).not.toBe(seller);
    expect(vault.sellerShare).toMatchObject({ kind: "address", account: seller, paidTo: seller });
    const economics = (await readNetwork(client, instance)).economics.find((entry) => entry.product === "stream");
    expect(economics?.feeShare ?? 0).toBeGreaterThan(0);
    expect(royaltyPayees(seller, economics?.feeRecipient ?? seller, economics?.feeShare ?? 0)).toEqual(vault.split?.payees.map((payee) => payee.listed));
  });

  it("works can be listed by contract, collection and artist; metadata and statements read", async () => {
    const all = await readWorks(client, instance);
    const listed = all.find((work) => work.tokenId === tokenId);
    expect(listed).toBeDefined();
    if (!listed) return;
    expect((await readWorks(client, instance, { collectionId: listed.collectionId })).every((work) => work.collectionId === listed.collectionId)).toBe(true);
    expect((await readWorks(client, instance, { artistId: listed.artistId })).map((work) => work.tokenId)).toContain(tokenId);
    const metadata = await readTokenMetadata(client, instance, ref);
    expect(metadata?.uri.startsWith("data:application/json")).toBe(true);
    expect(metadata?.recordStatus).toBeNull();
    expect(await readTokenMetadata(client, instance, { tokenId: 10n ** 12n })).toBeNull();
    const statements = await readStatements(client, instance, { token: a.stream, id: tokenId });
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
    // Every account a RoleGranted event names is a candidate, and each holder listed holds its role now.
    const grants = await readRoleGrants(client, instance);
    expect(grants.length).toBeGreaterThan(0);
    for (const role of state.roles) {
      for (const holder of role.holders) {
        const [isMember] = await client.readContract({ address: a.accessManager, abi: accessManagerAbi, functionName: "hasRole", args: [role.id, holder.account] });
        expect(isMember).toBe(true);
      }
      for (const grant of grants.filter((entry) => entry.roleId === role.id)) {
        const [isMember] = await client.readContract({ address: a.accessManager, abi: accessManagerAbi, functionName: "hasRole", args: [role.id, grant.account] });
        expect(role.holders.some((holder) => holder.account === grant.account)).toBe(isMember);
      }
    }
  });

  it("readSaleTerms: the opening bid and timings a new sale would get, as the auction itself computes them", async () => {
    const terms = await readSaleTerms(client, instance);
    expect(terms.allowlist).toBe(a.assetAllowlist);
    expect(terms.ethActive).toBe(true);
    expect(terms.firstBidMinimum).toBe(terms.openingBid > 1n ? terms.openingBid : 1n);
    expect(terms.incrementFloor).toBeGreaterThan(0n);
    const sale = await readSale(client, instance, ref);
    expect(sale.config).toEqual({ duration: terms.duration, extensionWindow: terms.extensionWindow, incrementShare: terms.incrementShare });
    expect(sale.restartDelay).toBe(terms.restartDelay);
    expect(terms.editionCloseOffset.curated).toBeGreaterThan(0);
  });

  it("its primary file is fetched and verified when it can be, and the fetch says why when it cannot", async () => {
    const page = await readWorkPage(client, instance, ref, { fetchFiles: "none", fetchRecord: false });
    const primary = page.files[0];
    if (primary?.onChain || (primary?.locators?.length ?? 0) > 0) {
      const file = await fetchWorkFile(client, instance, ref);
      expect(file.bytes.length).toBeGreaterThan(0);
    } else {
      // Nothing holds the bytes: not the content store, and no locator was ever recorded.
      await expect(fetchWorkFile(client, instance, ref)).rejects.toMatchObject({ code: "FILE_NOT_VERIFIED" });
    }
  });
});

// What the flows of r13 left on the chain (deployments/11155111/flows/r13.json in the contracts
// repository): an edition on the curated editions contract, and a work minted on an artist's
// own 1/1 contract from an item the artist's wallet approved.
describe.runIf(instance.name === "sepolia-r13")("what the code of sepolia-r13 added, read from sepolia-r13", () => {
  const independentToken: Address = "0xA664EaCb6D367E07A39Dd3e4aE9DD23f5551038d";
  const artistWallet: Address = "0x111Cb972e6734feA580D403555a2a0ed4Cd3Ae1B";

  it("readEdition carries the edition's royalty-rate lock, as editionOf answers it", async () => {
    const editionId = 2n;
    const [edition, stored] = await Promise.all([
      readEdition(client, instance, { editionId }),
      client.readContract({ address: a.streamEditions, abi: streamEditions6529Abi, functionName: "editionOf", args: [editionId] }),
    ]);
    expect(edition).toMatchObject({ exists: true, minter: a.editionAuction, royaltyRate: stored.royaltyRate, royaltyRateLocked: stored.royaltyRateLocked });
    // An edition nobody created has no lock.
    expect(await readEdition(client, instance, { editionId: 10n ** 12n })).toMatchObject({ exists: false, royaltyRateLocked: false });
  });

  it("readIndependentApproval names the wallet that approved a minted item, and its approval is used up", async () => {
    const work = await readWork(client, instance, { token: independentToken, tokenId: 1n });
    // A minted item can be neither approved again nor revoked, so this answer does not change.
    expect(await readIndependentApproval(client, instance, { token: independentToken, itemHash: work.itemHash })).toEqual({
      approved: true,
      used: true,
      royaltyRate: 5_000,
      approver: artistWallet,
      inForce: false,
    });
    expect(await readIndependentApproval(client, instance, { token: independentToken, itemHash: h("no such item") })).toEqual({
      approved: false,
      used: false,
      royaltyRate: 0,
      approver: null,
      inForce: false,
    });
  });
});
