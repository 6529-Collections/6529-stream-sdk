// SPDX-License-Identifier: Apache-2.0
import { encodeFunctionData, keccak256, parseEther, toBytes, zeroAddress, type Abi, type Address, type Hex } from "viem";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { accountsAbi } from "../../src/generated/abis/Accounts.js";
import { revenueEscrowAbi } from "../../src/generated/abis/RevenueEscrow.js";
import { statementLogAbi } from "../../src/generated/abis/StatementLog.js";
import { accessManagerAbi } from "../../src/generated/abis/AccessManager.js";
import { englishAuctionAbi } from "../../src/generated/abis/EnglishAuction.js";
import { stream6529Abi } from "../../src/generated/abis/Stream6529.js";
import { workRulesAbi } from "../../src/generated/abis/WorkRules.js";
import {
  LOCATOR_KIND,
  WORK_POWERS,
  abandonEditionSale,
  acceptPackage,
  addLocator,
  approveIndependentItem,
  attestFileComplete,
  placeBid,
  bidEdition,
  buildItem,
  cancelIdentityChange,
  claimAuctionCredit,
  claimDelivery,
  claimEditionBid,
  claimEditionBidFor,
  claimEditionCredit,
  claimMany,
  collectRoyalties,
  createCollectionThroughGate,
  deployIndependentContract,
  executeIdentityChange,
  expireEscrow,
  flushEscrow,
  forwardVault,
  finalizeRecord,
  itemHash,
  listIndependentContract,
  newArtistId,
  openCuratedEditionSale,
  openRecord,
  packageTree,
  prepareFile,
  previewCuratedItem,
  readAccount,
  readArtistId,
  readCc0TextFileId,
  readClaimable,
  readEdition,
  readEditionSale,
  readEscrow,
  readIsConsolidated,
  readNetworkVaults,
  readListingPlan,
  readNetwork,
  readPendingChange,
  readRoyaltyVault,
  readSale,
  readSaleTerms,
  readSplit,
  readStatements,
  readVault,
  readWork,
  readWorkFiles,
  readWorkPage,
  readWorkState,
  registerPackageThroughGate,
  releaseFromVault,
  releaseFromVaultTo,
  releaseSigned,
  renouncePowers,
  sendRescuedToMuseum,
  sepoliaR12,
  setRecord,
  settleEditionSale,
  settleOrRefund,
  settleSale,
  signIndependentConsent,
  signMove,
  signReleaseAuthorization,
  signRelicenseConsent,
  signReplacementAcceptance,
  signRenounce,
  signRoyaltyRateConsent,
  stageIdentityChange,
  startCuratedSale,
  startIndependentSale,
  vaultAddress,
  storeFile,
  withdrawBid,
  type StreamInstance,
} from "../../src/index.js";
import { allowClockDifferenceForTests, testProfile, send } from "../../src/testing.js";
import { art, forkOfSepolia, record } from "./anvil.js";

/**
 * The rest of what a wallet can do, run on a local fork of Sepolia r12: a work by two parties
 * with a split, a paused sale and a withdrawn bid, a refused delivery, record edits,
 * consents to a royalty change and a relicense (the network's call is made by impersonating
 * the network on the fork), finalizing, renouncing, account changes, and the Independent
 * consent and refund paths.
 */
const instance: StreamInstance = sepoliaR12;
const protocol = instance.protocol;
const fork = forkOfSepolia(8_598);
const { publicClient } = fork;

// The scenarios move the fork's clock by weeks; deadlines are still set from the chain's clock.
allowClockDifferenceForTests(true);

beforeAll(() => fork.start());
afterAll(() => {
  fork.stop();
});

describe("a work by two parties, and everything that can happen to it", () => {
  const artist = fork.wallet();
  const collaborator = fork.wallet();
  const bidder = fork.wallet();
  const other = fork.wallet();

  it("runs", async () => {
    await fork.fund(artist, collaborator, bidder, other);
    // A governed call, made the way the instance's governance table says: by the role's
    // holder, at once, or scheduled in the access manager and executed after the role's wait.
    const govern = async (contract: string, address: Address, abi: Abi, functionName: string, args: readonly unknown[]) => {
      const governed = instance.governance.functions.find((entry) => entry.contract === contract && entry.signature.startsWith(`${functionName}(`));
      if (!governed) throw new Error(`${contract}.${functionName} is not a governed function`);
      const role = instance.governance.roles.find((entry) => entry.name === governed.role);
      const holder = instance.governance.holdersAtGenesis.find((entry) => entry.role === governed.role)?.account;
      const caller = await fork.impersonate(role?.heldByNetwork ? instance.network : (holder ?? instance.network));
      if (governed.delay === 0) return send(caller, instance, { address, abi, functionName, args });
      const manager = { address: instance.addresses.accessManager, abi: accessManagerAbi } as const;
      const data = encodeFunctionData({ abi, functionName, args });
      await send(caller, instance, { ...manager, functionName: "schedule", args: [address, data, 0] });
      // The network view shows the call waiting, then ready.
      const waiting = (await readNetwork(publicClient, instance)).scheduled.find((operation) => operation.data === data);
      expect(waiting).toMatchObject({ what: `${contract}.${governed.signature}`, ready: false, target: address });
      await fork.travelBy(governed.delay + 1);
      expect((await readNetwork(publicClient, instance)).scheduled.find((operation) => operation.data === data)?.ready).toBe(true);
      return send(caller, instance, { ...manager, functionName: "execute", args: [address, data] });
    };
    const { collectionId } = await createCollectionThroughGate(artist, instance, { name: "SDK Fork Duo", metadataHash: keccak256(toBytes("duo")) });

    // A license that is not CC0 (CC0 can never be left), its text stored on chain.
    const byText = prepareFile(toBytes("Creative Commons Attribution 4.0 (test text)"), "text/plain");
    const mitText = prepareFile(toBytes("MIT License (test text)"), "text/plain");
    await storeFile(artist, instance, byText);
    await storeFile(artist, instance, mitText);
    expect((await attestFileComplete(artist, instance, { fileId: mitText.fileId })).complete).toBe(true);
    expect((await attestFileComplete(artist, instance, { fileId: mitText.fileId })).transactions).toEqual([]);

    // Three works by the same two parties, paid 70/30 through their accounts, in one package.
    const artistId = newArtistId(artist.address);
    const collaboratorId = newArtistId(collaborator.address);
    const make = async (name: string, edition: boolean) => {
      const media = prepareFile(art(name), "image/svg+xml");
      const json = prepareFile(record(name), "application/json");
      await storeFile(artist, instance, media);
      await storeFile(artist, instance, json);
      return buildItem(protocol, {
        artist: artist.address,
        artistId,
        collectionId,
        primary: { fileId: media.fileId, sha256: media.sha256 },
        recordFileId: json.fileId,
        license: { spdxId: "CC-BY-4.0", textFileId: byText.fileId },
        collaborators: [collaborator.address],
        payees: [
          { artistId, account: zeroAddress, share: 70_000 },
          { artistId: collaboratorId, account: zeroAddress, share: 30_000 },
        ],
        ...(edition ? { edition: { maxCount: 0 } } : {}),
      });
    };
    const paused = await make("Paused", false);
    const kept = await make("Kept", false);
    const master = await make("Master", true);
    const tree = packageTree([paused, kept, master].map((each) => itemHash(protocol, each.item)));
    const proofOf = (built: typeof kept) => tree.proofOf(itemHash(protocol, built.item));
    await registerPackageThroughGate(other, instance, tree.root);

    // Before anyone signs or has an account: the registry itself checks the item and answers
    // what the sale will pay, the lead counted as the artist its first acceptance will make it.
    const unsigned = await previewCuratedItem(publicClient, instance, { packageRoot: tree.root, item: kept.item, proof: proofOf(kept) });
    expect(unsigned).toMatchObject({ checkedOnChain: true, itemHash: itemHash(protocol, kept.item), artistId, royaltyRate: 6_529 });
    expect(unsigned.seller).toBe(vaultAddress(instance, kept.item.payees));
    // An item with its payees out of order is refused by name, before any signature.
    const unordered = { ...kept.item, payees: [...kept.item.payees].reverse() };
    await expect(previewCuratedItem(publicClient, instance, { packageRoot: tree.root, item: unordered, proof: [] })).rejects.toThrow(/PAYEE_ORDER/);
    await expect(
      acceptPackage(artist, instance, { packageRoot: tree.root, profile: testProfile(artist.address), items: [{ item: unordered, proof: [] }] })
    ).rejects.toThrow(/PAYEE_ORDER/);

    // Both parties accept; a start before the second acceptance is refused by the registry.
    await acceptPackage(artist, instance, { packageRoot: tree.root, profile: testProfile(artist.address) });
    await expect(startCuratedSale(artist, instance, { packageRoot: tree.root, item: kept.item, proof: proofOf(kept), media: kept.media })).rejects.toThrow();
    await acceptPackage(collaborator, instance, {
      packageRoot: tree.root,
      profile: testProfile(collaborator.address),
      items: [paused, kept, master].map((each) => ({ item: each.item, proof: proofOf(each) })),
    });
    // After the acceptances the answer is the same.
    const previewed = await previewCuratedItem(publicClient, instance, { packageRoot: tree.root, item: kept.item, proof: proofOf(kept) });
    expect(previewed).toMatchObject({ checkedOnChain: true, artistId, royaltyRate: 6_529 });
    expect(previewed.seller).toBe((await readSplit(publicClient, instance, kept.item.payees)).wallet);
    // The collaborator is a party, but only the lead artist's account can sign the move.
    await expect(
      startCuratedSale(collaborator, instance, { packageRoot: tree.root, item: kept.item, proof: proofOf(kept), media: kept.media })
    ).rejects.toMatchObject({ code: "INVALID_INPUT" });

    // --- A sale the network pauses: the top bidder takes the bid back.
    const first = await startCuratedSale(artist, instance, { packageRoot: tree.root, item: paused.item, proof: proofOf(paused), media: paused.media });
    const firstRef = { tokenId: first.tokenId };
    const opening = (await readSale(publicClient, instance, firstRef)).minimumBid ?? 0n;
    await placeBid(bidder, instance, { ...firstRef, amount: opening });
    await expect(withdrawBid(bidder, instance, firstRef)).rejects.toThrow();
    await govern("EnglishAuction", instance.addresses.englishAuction, englishAuctionAbi, "pause", [first.saleId, keccak256(toBytes("dispute"))]);
    expect((await readSale(publicClient, instance, firstRef)).state).toBe("paused");
    await withdrawBid(bidder, instance, firstRef);
    expect(await readSale(publicClient, instance, firstRef)).toMatchObject({ bid: 0n, bidder: null });
    expect((await claimAuctionCredit(bidder, instance)).amount).toBe(opening);

    // --- A sale whose winner cannot receive the work: it waits, and the bidder collects it.
    const second = await startCuratedSale(artist, instance, { packageRoot: tree.root, item: kept.item, proof: proofOf(kept), media: kept.media });
    const ref = { tokenId: second.tokenId };
    const refusing: Address = fork.wallet().address;
    await fork.testClient.setCode({ address: refusing, bytecode: "0x60006000fd" });
    await placeBid(bidder, instance, { ...ref, amount: opening, recipient: refusing });
    await fork.travelPast((await readSale(publicClient, instance, ref)).endTime);
    await settleSale(other, instance, ref);
    expect((await readSale(publicClient, instance, ref)).pendingDelivery).toBe(refusing);
    expect((await readWork(publicClient, instance, ref)).owner).toBe(instance.addresses.englishAuction);
    await claimDelivery(bidder, instance, ref);
    expect(await readWork(publicClient, instance, ref)).toMatchObject({ owner: bidder.address, firstSale: "sold" });

    // --- The split: each party takes its share, one of them to another address.
    const split = await readSplit(publicClient, instance, kept.item.payees);
    const shares = Object.fromEntries(split.payees.map((payee) => [payee.artistId.toString(), payee]));
    const artistPart = shares[artistId.toString()];
    const collaboratorPart = shares[collaboratorId.toString()];
    if (!artistPart || !collaboratorPart) throw new Error("both parties are payees");
    expect(artistPart.share).toBe(70_000);
    expect(artistPart.releasable * 3n).toBe(collaboratorPart.releasable * 7n);
    // Each payee's money goes to its payout address, and only that address can take it out.
    expect(artistPart).toMatchObject({ payoutAddress: artist.address, releasableBy: "payoutAddress" });
    await expect(releaseFromVault(other, instance, { payees: kept.item.payees, index: artistPart.index })).rejects.toThrow(/payout address/);
    await expect(releaseFromVaultTo(collaborator, instance, { payees: kept.item.payees, index: artistPart.index, recipient: other.address })).rejects.toThrow(
      /signReleaseAuthorization/
    );
    const before = await publicClient.getBalance({ address: other.address });
    expect((await releaseFromVaultTo(artist, instance, { payees: kept.item.payees, index: artistPart.index, recipient: other.address })).amount).toBe(
      artistPart.releasable
    );
    expect((await publicClient.getBalance({ address: other.address })) - before).toBe(artistPart.releasable);
    expect((await releaseFromVault(collaborator, instance, { payees: kept.item.payees, index: collaboratorPart.index })).amount).toBe(
      collaboratorPart.releasable
    );

    // --- The network's share of the sale sits in the fee vault; anyone forwards it to its destination.
    const fee = (await readNetworkVaults(publicClient, instance)).find((vault) => vault.vault === "fee");
    if (!fee) throw new Error("the instance has a fee vault");
    expect(fee.balance).toBeGreaterThan(0n);
    const destinationBefore = await publicClient.getBalance({ address: fee.destination });
    await forwardVault(other, instance, { vault: "fee", amount: fee.balance });
    expect((await publicClient.getBalance({ address: fee.destination })) - destinationBefore).toBe(fee.balance);

    // --- The escrow: a payment that could not be delivered waits there; anyone flushes it to its wallet.
    const escrowed = fork.wallet().address;
    await send(other, instance, { address: instance.addresses.revenueEscrow, abi: revenueEscrowAbi, functionName: "depositETH", args: [escrowed], value: parseEther("0.2") });
    expect(await readEscrow(publicClient, instance, escrowed)).toMatchObject({ owed: parseEther("0.2"), expirableNow: 0n });
    await expect(expireEscrow(other, instance, { wallet: escrowed })).rejects.toThrow();
    expect((await flushEscrow(other, instance, { wallet: escrowed })).amount).toBe(parseEther("0.2"));
    expect(await publicClient.getBalance({ address: escrowed })).toBe(parseEther("0.2"));

    // --- Royalties: a marketplace pays the royalty vault; anyone moves the seller vault's part on.
    const royaltyVault = await readRoyaltyVault(publicClient, instance, ref);
    expect(royaltyVault.receiver).not.toBe(split.wallet);
    expect(royaltyVault.sellerShare?.account).toBe(split.wallet);
    expect(await collectRoyalties(other, instance, ref)).toBeNull();
    // A royalty payment of 1 ETH arrives at the royalty vault.
    await fork.testClient.setBalance({ address: royaltyVault.receiver, value: (await publicClient.getBalance({ address: royaltyVault.receiver })) + parseEther("1") });
    const waiting = (await readRoyaltyVault(publicClient, instance, ref)).sellerShare?.releasable ?? 0n;
    expect(waiting).toBe(parseEther("0.75"));
    expect((await collectRoyalties(other, instance, ref))?.amount).toBe(waiting);
    const afterRoyalty = await readSplit(publicClient, instance, kept.item.payees);
    expect(afterRoyalty.payees.reduce((sum, payee) => sum + payee.releasable, 0n)).toBe(waiting);
    expect((await releaseFromVault(collaborator, instance, { payees: kept.item.payees, index: collaboratorPart.index })).amount).toBe((waiting * 3n) / 10n);

    // --- The artist signs a release of its royalty share to another address; someone else sends it.
    const beforeSigned = await publicClient.getBalance({ address: bidder.address });
    const signedRelease = await signReleaseAuthorization(artist, instance, { payees: kept.item.payees, index: artistPart.index, recipient: bidder.address, nonce: 1n, amount: "all" });
    // The vault in the signed message was computed locally from the payee list.
    expect(signedRelease.authorization.wallet).toBe(vaultAddress(instance, kept.item.payees));
    expect(signedRelease.authorization.wallet).toBe(split.wallet);
    await releaseSigned(other, instance, signedRelease);
    expect((await publicClient.getBalance({ address: bidder.address })) - beforeSigned).toBe((waiting * 7n) / 10n);
    await expect(releaseSigned(other, instance, signedRelease)).rejects.toThrow();

    // --- An edition action refuses an auction address that is not the instance's.
    await expect(claimEditionCredit(bidder, instance, { auction: other.address })).rejects.toMatchObject({ code: "INVALID_INPUT" });

    // --- The record: a new descriptive record, a registered copy elsewhere.
    const newRecord = prepareFile(record("Kept, renamed"), "application/json");
    await storeFile(artist, instance, newRecord);
    await expect(setRecord(bidder, instance, { ...ref, recordFileId: newRecord.fileId })).rejects.toThrow();
    const stateBefore = await readWorkState(publicClient, instance, ref);
    await setRecord(artist, instance, { ...ref, recordFileId: newRecord.fileId });
    const stateAfter = await readWorkState(publicClient, instance, ref);
    expect(stateAfter.recordFileId).toBe(newRecord.fileId);
    expect(stateAfter.version).toBe(stateBefore.version + 1);
    expect(stateAfter.stateHash).not.toBe(stateBefore.stateHash);
    expect((await readWorkPage(publicClient, instance, ref)).record.json).toMatchObject({ name: "Kept, renamed" });
    const primaryFile = kept.media[0]?.fileId as Hex;
    const uri = `ar://${"A".repeat(43)}`;
    await addLocator(artist, instance, { ...ref, fileId: primaryFile, kind: LOCATOR_KIND.ARWEAVE, uri });
    expect((await readWorkFiles(publicClient, instance, ref))[0]?.locators).toEqual([{ kind: LOCATOR_KIND.ARWEAVE, uri }]);

    // --- A royalty change: both parties consent to the same state and deadline, the network calls.
    const rules = { address: instance.addresses.workRules, abi: workRulesAbi } as const;
    const royaltyA = await signRoyaltyRateConsent(artist, instance, { ...ref, rate: 4_000 });
    const royaltyB = await signRoyaltyRateConsent(collaborator, instance, { ...ref, rate: 4_000, deadline: royaltyA.deadline });
    expect(royaltyB.stateHash).toBe(royaltyA.stateHash);
    await govern("WorkRules", rules.address, rules.abi, "setRoyaltyRate", [
      instance.addresses.stream,
      ref.tokenId,
      4_000,
      kept.item,
      royaltyA.stateHash,
      royaltyA.deadline,
      [royaltyA.proof, royaltyB.proof],
    ]);
    expect((await readWork(publicClient, instance, ref)).royalty.rate).toBe(4_000);

    // --- A relicense: the same, and one consent alone is not enough.
    const mit = { spdxId: "MIT", textFileId: mitText.fileId };
    const licenseA = await signRelicenseConsent(artist, instance, { ...ref, license: mit });
    const licenseB = await signRelicenseConsent(collaborator, instance, { ...ref, license: mit, deadline: licenseA.deadline });
    const relicense = (proofs: Hex[]) =>
      govern("WorkRules", rules.address, rules.abi, "relicense", [instance.addresses.stream, ref.tokenId, mit, kept.item, licenseA.stateHash, licenseA.deadline, proofs]);
    await expect(relicense([licenseA.proof])).rejects.toThrow();
    await relicense([licenseA.proof, licenseB.proof]);
    const relicensed = await readWorkPage(publicClient, instance, ref, { fetchFiles: "none" });
    expect(relicensed.license).toMatchObject({ spdxId: "MIT", atMint: { spdxId: "CC-BY-4.0" } });

    // --- Finalize: the artist at once; then the artist gives up repinning the renderer, sent by anyone.
    expect((await finalizeRecord(artist, instance, ref)).finalized).toBe(true);
    await expect(setRecord(artist, instance, { ...ref, recordFileId: kept.item.recordFileId })).rejects.toThrow();
    const renounce = await signRenounce(artist, instance, { ...ref, powers: WORK_POWERS.RENDERER_REPIN });
    await renouncePowers(other, instance, { ...ref, powers: WORK_POWERS.RENDERER_REPIN, consent: renounce });
    expect((await readWorkState(publicClient, instance, ref)).renouncedPowers & WORK_POWERS.RENDERER_REPIN).toBe(WORK_POWERS.RENDERER_REPIN);
    expect((await readWork(publicClient, instance, ref)).record).toMatchObject({ finalized: true, repinLocked: true });

    // --- Someone else finalizes another work: a notice first, the record fixed 14 days later.
    await fork.travelPast((await readSale(publicClient, instance, firstRef)).endTime);
    const masterSale = await startCuratedSale(artist, instance, { packageRoot: tree.root, item: master.item, proof: proofOf(master), media: master.media });
    const masterRef = { tokenId: masterSale.tokenId };
    await expect(finalizeRecord(other, instance, masterRef)).rejects.toThrow();

    // --- An edition bid claimed for its bidder by someone else: the refund is credited, then withdrawn.
    const edition = await openCuratedEditionSale(other, instance, { tokenId: masterSale.tokenId, item: master.item, packageRoot: tree.root, proof: proofOf(master) });
    const venue = { auction: instance.addresses.editionAuction, saleId: edition.saleId };
    const low = await bidEdition(bidder, instance, { ...venue, step: 2, quantity: 1 });
    await bidEdition(other, instance, { ...venue, step: 0, quantity: 3 });
    await fork.travelPast((await readSale(publicClient, instance, masterRef)).endTime);
    await settleSale(other, instance, masterRef);
    expect((await readWork(publicClient, instance, masterRef)).firstSale).toBe("unsold");
    expect((await readWork(publicClient, instance, masterRef)).owner).toBe(instance.addresses.museumVault);
    await fork.travelBy(16 * 60);
    expect(await settleEditionSale(other, instance, venue)).toMatchObject({ settled: true, voided: false });
    const claimed = await claimEditionBidFor(other, instance, { ...venue, bidId: low.bidId });
    expect(claimed.unitsWon).toBe(1n);
    expect(claimed.refund).toBeGreaterThan(0n);
    expect((await readClaimable(publicClient, instance, bidder.address)).editionAuction).toBe(claimed.refund);
    await claimEditionCredit(bidder, instance, { auction: venue.auction });
    expect((await readClaimable(publicClient, instance, bidder.address)).editionAuction).toBe(0n);
    const notice = await finalizeRecord(other, instance, masterRef);
    expect(notice.finalized).toBe(false);
    expect((await readWorkState(publicClient, instance, masterRef)).finalizeNoticeAt).toBeGreaterThan(0);
    await fork.travelBy(14 * 86_400 + 1);
    expect((await finalizeRecord(other, instance, masterRef)).finalized).toBe(true);

    // --- The account: a new payout address, staged by the account and applied 2 days later.
    const payout = fork.wallet().address;
    expect((await readArtistId(publicClient, instance, artist.address)).exists).toBe(true);
    const current = (await readAccount(publicClient, instance, artistId))?.identity;
    if (!current) throw new Error("the artist has an account");
    const staged = await stageIdentityChange(artist, instance, { artistId, next: { ...current, payout } });
    expect(staged.next).toMatchObject({ root: artist.address, payout });
    expect(await readPendingChange(publicClient, instance, artistId)).toMatchObject({ kind: "own", next: { payout } });
    await expect(executeIdentityChange(other, instance, artistId)).rejects.toThrow();
    await fork.travelBy(2 * 86_400 + 1);
    await executeIdentityChange(other, instance, artistId);
    expect(await readAccount(publicClient, instance, artistId)).toMatchObject({ payoutAddress: payout, identity: { root: artist.address } });
    expect(await readPendingChange(publicClient, instance, artistId)).toBeNull();

    // --- The network replaces the root: the new root signs its acceptance, and a wallet of the account contests.
    const newRoot = fork.wallet();
    const next = { root: newRoot.address, payout: newRoot.address, profileId: testProfile(artist.address).profileId, profileDocHash: testProfile(artist.address).profileDocHash };
    await expect(signReplacementAcceptance(other, instance, { artistId, next, evidenceHash: keccak256(toBytes("evidence")) })).rejects.toMatchObject({ code: "INVALID_INPUT" });
    const acceptance = await signReplacementAcceptance(newRoot, instance, { artistId, next, evidenceHash: keccak256(toBytes("evidence")) });
    await govern("Accounts", instance.addresses.accounts, accountsAbi, "stageReplacement", [artistId, next, keccak256(toBytes("evidence")), acceptance.deadline, acceptance.signature]);
    expect(await readPendingChange(publicClient, instance, artistId)).toMatchObject({ kind: "replacement", next: { root: newRoot.address }, contestedAt: 0 });
    expect(await readIsConsolidated(publicClient, instance, artist.address, newRoot.address)).toBe(false);
    await cancelIdentityChange(artist, instance, artistId);
    expect((await readPendingChange(publicClient, instance, artistId))?.contestedAt).toBeGreaterThan(0);
  });
});

describe("Independent Stream with a collaborator", () => {
  const artist = fork.wallet();
  const collaborator = fork.wallet();
  const bidder = fork.wallet();

  it("needs the collaborator's consent, and settles through settleOrRefund", async () => {
    await fork.fund(artist, collaborator, bidder);
    const { token } = await deployIndependentContract(artist, instance, { name: "SDK Fork Duo Studio", symbol: "SDKD" });
    const { feeShare } = await readListingPlan(publicClient, instance, token);
    await listIndependentContract(artist, instance, { expectedFeeShare: feeShare, token, profile: testProfile(artist.address) });
    const media = prepareFile(art("Duo"), "image/svg+xml");
    const json = prepareFile(record("Duo"), "application/json");
    await storeFile(artist, instance, media);
    await storeFile(artist, instance, json);
    const built = buildItem(protocol, {
      artist: artist.address,
      artistId: newArtistId(artist.address),
      collectionId: 1n,
      primary: { fileId: media.fileId, sha256: media.sha256 },
      recordFileId: json.fileId,
      license: { spdxId: "CC0-1.0", textFileId: (await readWorkPage(publicClient, instance, { tokenId: 1n }, { fetchFiles: "none", fetchRecord: false })).license?.textFileId as Hex },
      collaborators: [collaborator.address],
      // A collaborator without an account is paid at its own address.
      payees: [
        { artistId: newArtistId(artist.address), account: zeroAddress, share: 80_000 },
        { artistId: 0n, account: collaborator.address, share: 20_000 },
      ],
    });
    const rate = 5_000;
    await approveIndependentItem(artist, instance, { token, item: built.item, royaltyRate: rate });
    // Without the collaborator's consent, or with a consent to another rate, the start is refused.
    await expect(startIndependentSale(bidder, instance, { token, ...built })).rejects.toThrow();
    // A collaborator is not asked to sign for a rate the artist did not approve.
    await expect(signIndependentConsent(collaborator, instance, { token, item: built.item, royaltyRate: rate + 1 })).rejects.toMatchObject({
      code: "ITEM_NOT_APPROVED",
    });
    // And the listing is refused when the network's share is not the one that was agreed to.
    await expect(listIndependentContract(artist, instance, { expectedFeeShare: feeShare + 1, token })).resolves.toBeNull();
    const consent = await signIndependentConsent(collaborator, instance, { token, item: built.item, royaltyRate: rate });
    const started = await startIndependentSale(bidder, instance, { token, ...built, consents: [consent], firstBid: parseEther("0.05") });
    const ref = { token, tokenId: started.tokenId };
    await openRecord(bidder, instance, { ...ref, ...built });

    // settleOrRefund is refused before its time, and settles an honest sale like settle does.
    const sale = await readSale(publicClient, instance, ref);
    await fork.travelPast(sale.endTime);
    await expect(settleOrRefund(bidder, instance, ref)).rejects.toThrow();
    const refusableAt = (await readSale(publicClient, instance, ref)).refusableAt;
    expect(refusableAt).toBeGreaterThan(sale.endTime);
    await fork.travelPast(refusableAt);
    await settleOrRefund(bidder, instance, ref);
    expect(await readWork(publicClient, instance, ref)).toMatchObject({ owner: bidder.address, firstSale: "sold" });
    const split = await readSplit(publicClient, instance, built.item.payees);
    expect(split.payees.map((payee) => payee.share)).toEqual([20_000, 80_000]);
    expect(split.payees.every((payee) => payee.releasable > 0n)).toBe(true);
    expect(split.payees.map((payee) => payee.releasableBy)).toEqual(["anyone", "payoutAddress"]);
    // The collaborator, a payee at a fixed address, is paid by anyone through the claim router.
    const fixed = split.payees.find((payee) => payee.artistId === 0n);
    if (!fixed) throw new Error("the collaborator is a fixed payee");
    const collaboratorBefore = await publicClient.getBalance({ address: collaborator.address });
    await expect(claimMany(bidder, instance, { claims: [{ payees: built.item.payees, index: 1 - fixed.index }] })).rejects.toMatchObject({ code: "INVALID_INPUT" });
    await claimMany(bidder, instance, { claims: [{ payees: built.item.payees, index: fixed.index }] });
    expect((await publicClient.getBalance({ address: collaborator.address })) - collaboratorBefore).toBe(fixed.releasable);
  });
});

describe("the paths that run rarely", () => {
  const artist = fork.wallet();
  const bidder = fork.wallet();
  const anyone = fork.wallet();

  // A governed call by whoever the instance's governance table names for it (roles without a wait only).
  const asRole = async (contract: string, functionName: string) => {
    const governed = instance.governance.functions.find((entry) => entry.contract === contract && entry.signature.startsWith(`${functionName}(`));
    if (!governed || governed.delay !== 0) throw new Error(`${contract}.${functionName} is not callable at once`);
    const role = instance.governance.roles.find((entry) => entry.name === governed.role);
    const holder = instance.governance.holdersAtGenesis.find((entry) => entry.role === governed.role)?.account;
    return fork.impersonate(role?.heldByNetwork ? instance.network : (holder ?? instance.network));
  };

  it("an edition sale whose 1/1 was cancelled after a dispute is abandoned, and every bid comes back in full", async () => {
    await fork.fund(artist, bidder, anyone);
    const { collectionId } = await createCollectionThroughGate(artist, instance, { name: "SDK Fork Dispute", metadataHash: keccak256(toBytes("dispute")) });
    const media = prepareFile(art("Disputed"), "image/svg+xml");
    const json = prepareFile(record("Disputed"), "application/json");
    await storeFile(artist, instance, media);
    await storeFile(artist, instance, json);
    const built = buildItem(protocol, {
      artist: artist.address,
      artistId: newArtistId(artist.address),
      collectionId,
      primary: { fileId: media.fileId, sha256: media.sha256 },
      recordFileId: json.fileId,
      license: { spdxId: "CC0-1.0", textFileId: await readCc0TextFileId(publicClient, instance) },
      edition: { maxCount: 0 },
    });
    const tree = packageTree([itemHash(protocol, built.item)]);
    await registerPackageThroughGate(anyone, instance, tree.root);
    await acceptPackage(artist, instance, { packageRoot: tree.root, profile: testProfile(artist.address), items: [{ item: built.item, proof: [] }] });
    const started = await startCuratedSale(artist, instance, { packageRoot: tree.root, item: built.item, proof: [], media: built.media });
    const ref = { tokenId: started.tokenId };
    const edition = await openCuratedEditionSale(anyone, instance, { tokenId: started.tokenId, item: built.item, packageRoot: tree.root, proof: [] });
    const venue = { auction: instance.addresses.editionAuction, saleId: edition.saleId };
    const placed = await bidEdition(bidder, instance, { ...venue, step: 5, quantity: 2 });
    const opening = (await readSale(publicClient, instance, ref)).minimumBid ?? 0n;
    await placeBid(bidder, instance, { ...ref, amount: opening });

    // A running sale cannot be abandoned.
    await expect(abandonEditionSale(anyone, instance, venue)).rejects.toThrow();

    // The dispute: the sale is paused, the platform records the outcome, the network cancels.
    const auction = { address: instance.addresses.englishAuction, abi: englishAuctionAbi } as const;
    await send(await asRole("EnglishAuction", "pause"), instance, { ...auction, functionName: "pause", args: [started.saleId, keccak256(toBytes("dispute opened"))] });
    await send(await asRole("StatementLog", "appendPlatform"), instance, {
      address: instance.addresses.statementLog,
      abi: statementLogAbi,
      functionName: "appendPlatform",
      args: [
        {
          token: instance.addresses.stream,
          id: started.tokenId,
          kind: keccak256(toBytes("DISPUTE_OUTCOME")),
          schema: keccak256(toBytes("sdk-fork-test/dispute-outcome/1")),
          content: { algorithm: 2, digest: keccak256(toBytes("the outcome document")) },
          uri: `ar://${"A".repeat(43)}`,
          fileId: `0x${"00".repeat(32)}`,
          supersedes: `0x${"00".repeat(32)}`,
        },
      ],
    });
    const statements = await readStatements(publicClient, instance, { token: instance.addresses.stream, id: started.tokenId });
    expect(statements).toMatchObject({ count: 1, complete: true });
    const outcome = statements.latestDisputeOutcome;
    if (!outcome) throw new Error("the outcome was recorded");
    expect(outcome).toBe(statements.entries[0]?.entryHash);
    await send(await asRole("EnglishAuction", "cancel"), instance, { ...auction, functionName: "cancel", args: [started.saleId, outcome] });

    // The 1/1 is cancelled: its bid is credited back and the token is burned.
    expect((await readSale(publicClient, instance, ref)).state).toBe("cancelled");
    expect((await readClaimable(publicClient, instance, bidder.address)).englishAuction).toBe(opening);
    expect((await readWork(publicClient, instance, ref)).owner).toBeNull();
    const page = await readWorkPage(publicClient, instance, ref, { fetchFiles: "none" });
    expect(page.sale.state).toBe("cancelled");

    // The edition sale can be abandoned only 21 days after its scheduled close.
    const open = await readEditionSale(publicClient, instance, ref);
    expect(open?.abandonable).toBe(false);
    await expect(abandonEditionSale(anyone, instance, venue)).rejects.toThrow();
    await fork.travelPast((open?.closeAt ?? 0n) + 21n * 86_400n);
    expect((await readEditionSale(publicClient, instance, ref))?.abandonable).toBe(true);
    await abandonEditionSale(anyone, instance, venue);
    expect((await readEditionSale(publicClient, instance, ref))?.status).toBe("void");
    expect(await settleEditionSale(anyone, instance, venue)).toMatchObject({ settled: false, voided: true, transactions: [] });

    // Every bid comes back in full, and no copy exists.
    const claimed = await claimEditionBid(bidder, instance, { ...venue, bidId: placed.bidId });
    expect(claimed).toMatchObject({ unitsWon: 0n, refund: placed.paid });
    expect(await readEdition(publicClient, instance, { editionId: started.tokenId })).toMatchObject({ minted: 0, supplySealed: true, sealedMaximum: 0 });
  });

  it("an escrow credit nobody collects for the unclaimed period moves to the network", async () => {
    await fork.fund(anyone);
    const forgotten = fork.wallet().address;
    const escrow = { address: instance.addresses.revenueEscrow, abi: revenueEscrowAbi } as const;
    await send(anyone, instance, { ...escrow, functionName: "depositETH", args: [forgotten], value: parseEther("0.3") });
    expect(await readEscrow(publicClient, instance, forgotten)).toMatchObject({ owed: parseEther("0.3"), expirableNow: 0n });
    await expect(expireEscrow(anyone, instance, { wallet: forgotten })).rejects.toThrow();

    const period = (await readNetwork(publicClient, instance)).settings.find((setting) => setting.getter === "unclaimedPeriod()")?.now;
    if (!period) throw new Error("the instance has an unclaimed period");
    await fork.travelBy(Number(period) - 3_600);
    await expect(expireEscrow(anyone, instance, { wallet: forgotten })).rejects.toThrow();
    await fork.travelBy(3_601);
    expect((await readEscrow(publicClient, instance, forgotten)).expirableNow).toBe(parseEther("0.3"));

    const feeBefore = (await readEscrow(publicClient, instance, instance.addresses.feeVault)).owed;
    await expireEscrow(anyone, instance, { wallet: forgotten });
    expect(await readEscrow(publicClient, instance, forgotten)).toMatchObject({ owed: 0n, expirableNow: 0n });
    // It became the fee vault's credit, which never expires, and anyone flushes it to the vault.
    const fee = await readEscrow(publicClient, instance, instance.addresses.feeVault);
    expect(fee.owed - feeBefore).toBe(parseEther("0.3"));
    expect(fee.expirableNow).toBe(0n);
    const vaultBefore = await publicClient.getBalance({ address: instance.addresses.feeVault });
    expect((await flushEscrow(anyone, instance, { wallet: instance.addresses.feeVault })).amount).toBe(fee.owed);
    expect((await publicClient.getBalance({ address: instance.addresses.feeVault })) - vaultBefore).toBe(fee.owed);
  });
});

describe("a curated sale started with a first bid", () => {
  const artist = fork.wallet();
  const bidder = fork.wallet();
  const other = fork.wallet();

  it("pays proceeds and royalties out of vaults the start did not create", async () => {
    await fork.fund(artist, bidder, other);
    const { collectionId } = await createCollectionThroughGate(artist, instance, { name: "SDK Fork First Bid", metadataHash: keccak256(toBytes("first bid")) });
    const media = prepareFile(art("First bid"), "image/svg+xml");
    const json = prepareFile(record("First bid"), "application/json");
    await storeFile(artist, instance, media);
    await storeFile(artist, instance, json);
    const built = buildItem(protocol, {
      artist: artist.address,
      artistId: newArtistId(artist.address),
      collectionId,
      primary: { fileId: media.fileId, sha256: media.sha256 },
      recordFileId: json.fileId,
      license: { spdxId: "CC0-1.0", textFileId: await readCc0TextFileId(publicClient, instance) },
    });
    const tree = packageTree([itemHash(protocol, built.item)]);
    await registerPackageThroughGate(other, instance, tree.root);
    await acceptPackage(artist, instance, { packageRoot: tree.root, profile: testProfile(artist.address) });

    // The artist signs the move and the first bidder sends the start with its bid. The auction
    // mints the work itself: no starter runs, so nobody creates the two vaults.
    const move = await signMove(artist, instance, { packageRoot: tree.root, item: built.item, proof: [] });
    const firstBid = (await readSaleTerms(publicClient, instance)).firstBidMinimum;
    const started = await startCuratedSale(bidder, instance, { packageRoot: tree.root, item: built.item, proof: [], media: built.media, move, firstBid });
    const ref = { tokenId: started.tokenId };
    // A rerun finds the work minted, sends nothing and says what that start left for later calls.
    const rerun = async () => (await startCuratedSale(other, instance, { packageRoot: tree.root, item: built.item, proof: [], media: built.media, move })).alreadyStarted;
    const left = await rerun();
    expect(left).toMatchObject({ sellerVault: vaultAddress(instance, built.item.payees), sellerVaultCreated: false, royaltyVaultCreated: false, recordOpened: false });
    await openRecord(other, instance, { tokenId: started.tokenId, item: built.item, media: built.media });
    await fork.travelPast((await readSale(publicClient, instance, ref)).endTime);
    await settleSale(other, instance, ref);
    expect((await readWork(publicClient, instance, ref)).owner).toBe(bidder.address);

    // The proceeds wait at the seller vault's address, and the ledger has no vault there.
    const waitingSplit = await readSplit(publicClient, instance, built.item.payees);
    const due = waitingSplit.payees[0]?.releasable ?? 0n;
    expect(waitingSplit.created).toBe(false);
    expect(due).toBeGreaterThan(0n);
    expect(await readVault(publicClient, instance, waitingSplit.wallet)).toBeNull();
    // Another wallet is refused before anything is sent: no vault is created for a release that cannot follow.
    await expect(releaseFromVault(other, instance, { payees: built.item.payees, index: 0 })).rejects.toThrow(/payout address/);
    expect((await readSplit(publicClient, instance, built.item.payees)).created).toBe(false);

    // The artist's release creates the vault first, then pays.
    const paid = await releaseFromVault(artist, instance, { payees: built.item.payees, index: 0 });
    expect(paid.vaultCreated).not.toBeNull();
    expect(paid.amount).toBe(due);
    const paidSplit = await readSplit(publicClient, instance, built.item.payees);
    expect(paidSplit.created).toBe(true);
    expect(paidSplit.payees[0]).toMatchObject({ releasable: 0n, released: due });
    expect((await readVault(publicClient, instance, waitingSplit.wallet))?.wallet).toBe(waitingSplit.wallet);

    // The royalty vault was not created either: its payees are rebuilt from the sale.
    const royalty = await readRoyaltyVault(publicClient, instance, ref);
    expect(royalty.receiver).not.toBe(waitingSplit.wallet);
    expect(royalty.split).toMatchObject({ wallet: royalty.receiver, created: false });
    expect(royalty.sellerShare?.account).toBe(waitingSplit.wallet);
    expect(await collectRoyalties(other, instance, ref)).toBeNull();
    const page = await readWorkPage(publicClient, instance, ref, { fetchFiles: "none", fetchRecord: false });
    expect(page.royaltyVault?.split?.created).toBe(false);
    expect(page.split?.created).toBe(true);

    // A royalty payment of 1 ETH arrives at the address.
    await fork.testClient.setBalance({ address: royalty.receiver, value: (await publicClient.getBalance({ address: royalty.receiver })) + parseEther("1") });
    const waiting = (await readRoyaltyVault(publicClient, instance, ref)).sellerShare?.releasable ?? 0n;
    expect(waiting).toBeGreaterThan(0n);
    // The router creates no vault: its claim of the same share is skipped, by the ledger's name for it.
    const royaltyList = royalty.split?.payees.map((payee) => payee.listed) ?? [];
    const skipped = await claimMany(other, instance, { claims: [{ payees: royaltyList, index: royalty.sellerShare?.index ?? 0 }], continueOnFailure: true });
    expect(skipped.amounts).toEqual([0n]);
    expect(skipped.failed).toMatchObject([{ contractError: "WalletNotDeployed" }]);
    // Anyone moves the seller vault's part on, and the royalty vault is created on the way.
    const moved = await collectRoyalties(other, instance, ref);
    expect(moved?.vaultCreated).not.toBeNull();
    expect(moved?.amount).toBe(waiting);
    expect((await readRoyaltyVault(publicClient, instance, ref)).split).toMatchObject({ wallet: royalty.receiver, created: true });
    expect((await readSplit(publicClient, instance, built.item.payees)).payees[0]?.releasable).toBe(waiting);
    // With both vaults created, a release is one transaction again.
    expect(await releaseFromVault(artist, instance, { payees: built.item.payees, index: 0 })).toMatchObject({ amount: waiting, vaultCreated: null });
    expect(await rerun()).toEqual({ sellerVault: waitingSplit.wallet, sellerVaultCreated: true, royaltyVault: royalty.receiver, royaltyVaultCreated: true, recordOpened: true });
  });
});

describe("a rescued work", () => {
  const artist = fork.wallet();
  const anyone = fork.wallet();

  // Last in the file: it removes the auction as a minter of the fork's Stream contract.
  it("is sent to the museum by anyone once the network rescued it into the auction", async () => {
    await fork.fund(artist, anyone);
    const network = await fork.impersonate(instance.network);
    const { collectionId } = await createCollectionThroughGate(artist, instance, { name: "SDK Fork Rescue", metadataHash: keccak256(toBytes("rescue")) });
    const media = prepareFile(art("Rescued"), "image/svg+xml");
    const json = prepareFile(record("Rescued"), "application/json");
    await storeFile(artist, instance, media);
    await storeFile(artist, instance, json);
    const built = buildItem(protocol, {
      artist: artist.address,
      artistId: newArtistId(artist.address),
      collectionId,
      primary: { fileId: media.fileId, sha256: media.sha256 },
      recordFileId: json.fileId,
      license: { spdxId: "CC0-1.0", textFileId: await readCc0TextFileId(publicClient, instance) },
    });
    const tree = packageTree([itemHash(protocol, built.item)]);
    await registerPackageThroughGate(anyone, instance, tree.root);
    await acceptPackage(artist, instance, { packageRoot: tree.root, profile: testProfile(artist.address) });
    const started = await startCuratedSale(artist, instance, { packageRoot: tree.root, item: built.item, proof: [], media: built.media });
    const ref = { tokenId: started.tokenId };
    // A work in a running sale is not a rescued work.
    await expect(sendRescuedToMuseum(anyone, instance, ref)).rejects.toThrow();

    // The network removes the auction as a minter, waits out the rescue delay, and rescues the work.
    const stream = { address: instance.addresses.stream, abi: stream6529Abi } as const;
    await send(network, instance, { ...stream, functionName: "removeMinter", args: [instance.addresses.englishAuction] });
    const rescueDelay = await publicClient.readContract({ ...stream, functionName: "rescueDelay" });
    await fork.travelBy(rescueDelay + 1);
    await send(network, instance, { ...stream, functionName: "rescue", args: [started.tokenId, instance.addresses.englishAuction] });
    expect(await readWork(publicClient, instance, ref)).toMatchObject({ firstSale: "rescued", owner: instance.addresses.englishAuction });
    await sendRescuedToMuseum(anyone, instance, ref);
    expect(await readWork(publicClient, instance, ref)).toMatchObject({ firstSale: "rescued", owner: instance.addresses.museumVault });
  });
});
