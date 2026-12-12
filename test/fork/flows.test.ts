// SPDX-License-Identifier: Apache-2.0
import { spawn, type ChildProcess } from "node:child_process";

import {
  createPublicClient,
  createTestClient,
  createWalletClient,
  http,
  keccak256,
  parseEther,
  toBytes,
  type Address,
  type PublicClient,
} from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { sepolia } from "viem/chains";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  abandonEditionSale,
  acceptPackage,
  approveIndependentItem,
  placeBid,
  bidEdition,
  buildItem,
  cc0License,
  claimAuctionCredit,
  claimEditionBid,
  createCollectionThroughGate,
  deployIndependentContract,
  deployIndependentEditions,
  fetchRecord,
  fetchWorkFile,
  isPackageItem,
  itemHash,
  listIndependentContract,
  openCuratedEditionSale,
  openIndependentEditionSale,
  openRecord,
  packageTree,
  prepareFile,
  raiseEditionBid,
  readArtistId,
  readCc0TextFileId,
  readClaimable,
  readEditionBids,
  readEditionSale,
  readGate,
  readListingPlan,
  readMintedToken,
  readPackageStatus,
  readSale,
  readSaleHistory,
  readSplit,
  readWork,
  readWorkItem,
  readWorkMint,
  readWorkPage,
  registerPackageThroughGate,
  releaseFromVault,
  restartSale,
  sepoliaR12,
  settleEditionSale,
  settleSale,
  startCuratedSale,
  startIndependentSale,
  storeFile,
  type StreamClients,
  type StreamInstance,
  vaultAddress,
} from "../../src/index.js";
import { allowClockDifferenceForTests, testProfile } from "../../src/testing.js";

/**
 * Every action of the library, run in order against a local anvil fork of Sepolia r12: the
 * real contracts, throwaway keys made for the run, and balances the fork hands out. Nothing
 * reaches Sepolia.
 *
 *   npm run test:fork        (needs `anvil` from Foundry on the PATH)
 *   SEPOLIA_RPC_URL=...      the RPC to fork from (default: a public one)
 */
const instance: StreamInstance = sepoliaR12;
const protocol = instance.protocol;
const PORT = 8_599;
const url = `http://127.0.0.1:${PORT}`;
const forkFrom = process.env["SEPOLIA_RPC_URL"] ?? "https://ethereum-sepolia-rpc.publicnode.com";

let anvil: ChildProcess;
const publicClient = createPublicClient({ chain: sepolia, transport: http(url) }) as PublicClient;
const testClient = createTestClient({ chain: sepolia, mode: "anvil", transport: http(url) });

function wallet(): StreamClients & { address: Address } {
  const account = privateKeyToAccount(generatePrivateKey());
  return {
    public: publicClient,
    wallet: createWalletClient({ account, chain: sepolia, transport: http(url) }),
    address: account.address,
  };
}

async function fund(...wallets: { address: Address }[]): Promise<void> {
  for (const each of wallets) await testClient.setBalance({ address: each.address, value: parseEther("10") });
}

/** Moves the fork's clock to `timestamp` plus a second, and mines a block there. */
async function travelPast(timestamp: bigint): Promise<void> {
  const block = await publicClient.getBlock();
  if (timestamp >= block.timestamp) {
    await testClient.increaseTime({ seconds: Number(timestamp - block.timestamp) + 1 });
  }
  await testClient.mine({ blocks: 1 });
}

/** A small SVG no other run has stored: a token contract mints a content hash once. */
function art(label: string): Uint8Array {
  const unique = keccak256(toBytes(`${label} ${generatePrivateKey()}`));
  return toBytes(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><title>${unique}</title><rect width="10" height="10"/></svg>`);
}

function record(name: string): Uint8Array {
  return toBytes(JSON.stringify({ name, description: "Made by the SDK's fork test.", artists: ["SDK Test"], year: 2026 }));
}

// The scenarios move the fork's clock; deadlines are still set from the chain's clock.
allowClockDifferenceForTests(true);

beforeAll(async () => {
  anvil = spawn("anvil", ["--fork-url", forkFrom, "--port", String(PORT), "--silent"], { stdio: "ignore" });
  for (let attempt = 0; attempt < 120; attempt++) {
    try {
      await publicClient.getBlockNumber();
      return;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }
  throw new Error("anvil did not start");
});

afterAll(() => {
  anvil.kill();
});

describe("the curated flow through the open gate", () => {
  const artist = wallet();
  const first = wallet();
  const second = wallet();

  it("creates, sells and pays out an edition master", async () => {
    await fund(artist, first, second);
    expect(await readGate(publicClient, instance, artist.address)).toEqual({ collections: true, packages: true });

    // A collection, the files, and a package of two items (so the proofs are not empty).
    const { collectionId } = await createCollectionThroughGate(artist, instance, { name: "SDK Fork Test", metadataHash: keccak256(toBytes("metadata")) });
    const { artistId, exists } = await readArtistId(publicClient, instance, artist.address);
    expect(exists).toBe(false);
    const license = cc0License(await readCc0TextFileId(publicClient, instance));
    const drafts = ["One", "Two"].map((name) => ({
      media: prepareFile(art(name), "image/svg+xml"),
      json: prepareFile(record(name), "application/json"),
    }));
    const built = [];
    for (const [index, draft] of drafts.entries()) {
      expect((await storeFile(artist, instance, draft.media)).fileId).toBe(draft.media.fileId);
      await storeFile(artist, instance, draft.json);
      expect((await storeFile(artist, instance, draft.json)).transactions).toEqual([]);
      built.push(
        buildItem(protocol, {
          artist: artist.address,
          artistId,
          collectionId,
          primary: { fileId: draft.media.fileId, sha256: draft.media.sha256 },
          recordFileId: draft.json.fileId,
          license,
          ...(index === 0 ? { edition: { maxCount: 3 } } : {}),
        })
      );
    }
    const [master, plain] = built;
    if (!master || !plain) throw new Error("two items were built");
    const tree = packageTree(built.map((each) => itemHash(protocol, each.item)));
    const proof = tree.proofOf(itemHash(protocol, master.item));
    expect(proof).toHaveLength(1);
    expect(isPackageItem(proof, tree.root, itemHash(protocol, master.item))).toBe(true);

    // Register through the gate, accept, start.
    expect(await readPackageStatus(publicClient, instance, tree.root)).toBe("none");
    expect(await registerPackageThroughGate(artist, instance, tree.root)).not.toBeNull();
    expect(await registerPackageThroughGate(first, instance, tree.root)).toBeNull();
    expect(await readPackageStatus(publicClient, instance, tree.root)).toBe("approved");
    await expect(acceptPackage(artist, instance, { packageRoot: tree.root })).rejects.toMatchObject({ code: "INVALID_INPUT" });
    expect(await acceptPackage(artist, instance, { packageRoot: tree.root, profile: testProfile(artist.address) })).not.toBeNull();
    expect(await acceptPackage(artist, instance, { packageRoot: tree.root })).toBeNull();
    expect((await readArtistId(publicClient, instance, artist.address)).exists).toBe(true);

    // Another wallet cannot sign the artist's move.
    await expect(startCuratedSale(first, instance, { packageRoot: tree.root, item: master.item, proof, media: master.media })).rejects.toMatchObject({
      code: "INVALID_INPUT",
    });
    const started = await startCuratedSale(artist, instance, { packageRoot: tree.root, item: master.item, proof, media: master.media });
    expect(started.sent).not.toBeNull();
    expect(started.alreadyStarted).toBeNull();
    const again = await startCuratedSale(artist, instance, { packageRoot: tree.root, item: master.item, proof, media: master.media });
    expect(again).toMatchObject({ tokenId: started.tokenId, saleId: started.saleId, sent: null });
    // The start went through the starter, which created the work's vaults and opened its record.
    expect(again.alreadyStarted).toMatchObject({ sellerVault: vaultAddress(instance, master.item.payees), sellerVaultCreated: true, recordOpened: true });
    expect(again.alreadyStarted?.royaltyVault).not.toBeNull();
    expect(again.alreadyStarted?.royaltyVaultCreated).toBe(true);
    const ref = { tokenId: started.tokenId };

    // The same image as another item is refused, not adopted.
    await expect(readMintedToken(publicClient, instance, instance.addresses.stream, { ...master.item, collectionId: 1n })).rejects.toMatchObject({
      code: "CONTENT_ALREADY_MINTED",
    });

    // The edition sale, and the record (the starter opened it; this marks it complete).
    const edition = await openCuratedEditionSale(artist, instance, { tokenId: started.tokenId, item: master.item, packageRoot: tree.root, proof });
    expect(edition.sent).not.toBeNull();
    expect((await openCuratedEditionSale(first, instance, { tokenId: started.tokenId, item: master.item, packageRoot: tree.root, proof })).sent).toBeNull();
    const published = await openRecord(first, instance, { tokenId: started.tokenId, item: master.item, media: master.media });
    expect(published.opened).toBeNull();
    expect(published.completed).not.toBeNull();

    // What the chain now says, each part verified by the reads.
    const work = await readWork(publicClient, instance, ref);
    expect(work.itemHash).toBe(itemHash(protocol, master.item));
    expect(work.artistId).toBe(artistId);
    expect(work.collection.name).toBe("SDK Fork Test");
    expect(work.license?.spdxId).toBe("CC0-1.0");
    expect(work.record).toMatchObject({ opened: true, onChainComplete: true });
    expect(work.firstSale).toBe("none");
    expect(work.listing).toBeNull();
    const page = await readWorkPage(publicClient, instance, ref, { fetchFiles: "all" });
    expect(page.checks).toEqual({ itemMatchesToken: true, contentMatchesPrimaryFile: true, filesMatchItem: true, splitMatchesMint: true, filesVerified: true });
    expect(page.item).toEqual(master.item);
    expect(page.record.json).toMatchObject({ name: "One" });
    expect(page.sale.state).toBe("active");
    expect(page.sale).toMatchObject({ listing: null, served: true });
    expect(page.editionSale?.status).toBe("open");
    const found = await readWorkItem(publicClient, instance, ref);
    expect(found?.source).toBe("record");
    expect(found?.item).toEqual(master.item);
    const mint = await readWorkMint(publicClient, instance, ref);
    expect(mint).toMatchObject({ contentHash: master.item.contentHash, packageRoot: tree.root });
    const file = await fetchWorkFile(publicClient, instance, ref);
    expect(file).toMatchObject({ source: "onchain", mimeType: "image/svg+xml" });
    expect(file.bytes).toEqual(drafts[0]?.media.bytes);
    expect(await fetchRecord(publicClient, instance, work.record.recordFileId)).toMatchObject({ name: "One" });

    // Two bids on the 1/1; the first bidder is credited when outbid.
    const opening = (await readSale(publicClient, instance, ref)).minimumBid;
    if (opening === null) throw new Error("the sale takes bids");
    await expect(placeBid(first, instance, { ...ref, amount: opening - 1n })).rejects.toMatchObject({ code: "INVALID_INPUT" });
    await placeBid(first, instance, { ...ref, amount: opening });
    const next = (await readSale(publicClient, instance, ref)).minimumBid ?? 0n;
    expect(next).toBeGreaterThan(opening);
    await placeBid(second, instance, { ...ref, amount: next });
    expect((await readClaimable(publicClient, instance, first.address)).englishAuction).toBe(opening);
    expect((await claimAuctionCredit(first, instance)).amount).toBe(opening);

    // Edition bids: two at step 0 raised to step 4, two at step 3. The cap is 3.
    const venue = { auction: instance.addresses.editionAuction, saleId: edition.saleId };
    const low = await bidEdition(first, instance, { ...venue, step: 0, quantity: 2 });
    const high = await bidEdition(second, instance, { ...venue, step: 3, quantity: 2 });
    expect(high.paid).toBeGreaterThan(low.paid);
    const raised = await raiseEditionBid(first, instance, { ...venue, bidId: low.bidId, newStep: 4 });
    expect(raised.paid).toBeGreaterThan(0n);
    const open = await readEditionSale(publicClient, instance, ref);
    expect(open).toMatchObject({ status: "open", maxCount: 3, bidCount: 2, biddingOpen: true });
    expect(await readEditionBids(publicClient, instance, venue, edition.saleId, { bidder: first.address })).toMatchObject([
      { bidId: low.bidId, step: 4, quantity: 2, claimed: null },
    ]);

    // After the end: anyone settles, the winner holds the work, the history tells it.
    await travelPast((await readSale(publicClient, instance, ref)).endTime);
    expect((await readSale(publicClient, instance, ref)).state).toBe("ended");
    await settleSale(first, instance, ref);
    const sold = await readWork(publicClient, instance, ref);
    expect(sold.owner).toBe(second.address);
    expect(sold.firstSale).toBe("sold");
    const history = await readSaleHistory(publicClient, instance, ref);
    expect(history.bids.map((each) => each.bidder)).toEqual([second.address, first.address]);
    expect(history.settlement).toMatchObject({ buyer: second.address, price: next });

    // The edition sale closes 15 minutes after the 1/1; it settles, and each bid is claimed.
    await travelPast((await readEditionSale(publicClient, instance, ref))?.endTime ?? 0n);
    expect((await settleEditionSale(first, instance, venue)).settled).toBe(true);
    const cleared = await readEditionSale(publicClient, instance, ref);
    expect(cleared?.status).toBe("settled");
    expect(cleared?.clearing?.count).toBe(3n);
    const firstClaim = await claimEditionBid(first, instance, { ...venue, bidId: low.bidId });
    const secondClaim = await claimEditionBid(second, instance, { ...venue, bidId: high.bidId });
    expect(firstClaim.unitsWon + secondClaim.unitsWon).toBe(3n);
    expect(firstClaim.unitsWon).toBe(2n);

    // The artist takes the proceeds out of the seller vault.
    const split = await readSplit(publicClient, instance, master.item.payees);
    expect(split.wallet).toBe(mint?.seller);
    const releasable = split.payees[0]?.releasable ?? 0n;
    expect(releasable).toBeGreaterThan(0n);
    expect((await releaseFromVault(artist, instance, { payees: master.item.payees, index: 0 })).amount).toBe(releasable);
    expect((await readSplit(publicClient, instance, master.item.payees)).payees[0]).toMatchObject({ releasable: 0n, released: releasable });
  });
});

describe("the Independent flow", () => {
  const artist = wallet();
  const bidder = wallet();

  it("deploys, lists, creates, sells, and offers an unsold work again", async () => {
    await fund(artist, bidder);
    const profile = testProfile(artist.address);

    // The artist's own pair of contracts, listed.
    const { token } = await deployIndependentContract(artist, instance, { name: "SDK Fork Studio", symbol: "SDKF" });
    // A contract the registry has not listed is no work of the instance, whatever it answers.
    await expect(readWork(publicClient, instance, { token, tokenId: 1n })).rejects.toMatchObject({ code: "NOT_LISTED" });
    await expect(readSale(publicClient, instance, { token, tokenId: 1n })).rejects.toMatchObject({ code: "NOT_LISTED" });
    const { feeShare } = await readListingPlan(publicClient, instance, token);
    await expect(listIndependentContract(artist, instance, { expectedFeeShare: feeShare, token })).rejects.toMatchObject({ code: "INVALID_INPUT" });
    expect(await listIndependentContract(artist, instance, { expectedFeeShare: feeShare, token, profile })).not.toBeNull();
    expect(await listIndependentContract(artist, instance, { expectedFeeShare: feeShare, token })).toBeNull();
    const { token: editions } = await deployIndependentEditions(artist, instance, { name: "SDK Fork Studio Editions", symbol: "SDKFE", master: token });
    expect(await listIndependentContract(artist, instance, { expectedFeeShare: feeShare, token: editions })).not.toBeNull();
    const { artistId, exists } = await readArtistId(publicClient, instance, artist.address);
    expect(exists).toBe(true);

    // A work: files, the artist's approval at a 5% royalty, the start, its edition sale and record.
    const license = cc0License(await readCc0TextFileId(publicClient, instance));
    const make = async (name: string, edition: boolean) => {
      const media = prepareFile(art(name), "image/svg+xml");
      const json = prepareFile(record(name), "application/json");
      await storeFile(artist, instance, media);
      await storeFile(artist, instance, json);
      return buildItem(protocol, {
        artist: artist.address,
        artistId,
        collectionId: 1n,
        primary: { fileId: media.fileId, sha256: media.sha256 },
        recordFileId: json.fileId,
        license,
        ...(edition ? { edition: { maxCount: 0 } } : {}),
      });
    };
    const work = await make("Sold", true);
    await expect(startIndependentSale(bidder, instance, { token, ...work })).rejects.toThrow();
    expect(await approveIndependentItem(artist, instance, { token, item: work.item, royaltyRate: 5_000 })).not.toBeNull();
    expect(await approveIndependentItem(artist, instance, { token, item: work.item, royaltyRate: 5_000 })).toBeNull();

    // Anyone starts the sale, here with a first bid.
    const opening = parseEther("0.05");
    const started = await startIndependentSale(bidder, instance, { token, ...work, firstBid: opening });
    expect(started.sent).not.toBeNull();
    expect(await startIndependentSale(bidder, instance, { token, ...work })).toMatchObject({ sent: null, alreadyStarted: null });
    const ref = { token, tokenId: started.tokenId };
    const live = await readSale(publicClient, instance, ref);
    expect(live).toMatchObject({ state: "active", bid: opening, bidder: bidder.address, served: true, listing: { status: "active", artistId, feeShare } });
    expect(live.minimumBid).not.toBeNull();
    const edition = await openIndependentEditionSale(bidder, instance, { editions, tokenId: started.tokenId, item: work.item });
    expect(edition.sent).not.toBeNull();
    expect(await readEditionSale(publicClient, instance, ref)).toMatchObject({
      auction: instance.addresses.independentEditionAuction,
      editions,
      status: "open",
    });
    const published = await openRecord(bidder, instance, { ...ref, item: work.item, media: work.media });
    expect(published.opened).not.toBeNull();
    expect(published.completed).not.toBeNull();

    await travelPast((await readSale(publicClient, instance, ref)).endTime);
    await settleSale(artist, instance, ref);
    const sold = await readWork(publicClient, instance, ref);
    expect(sold).toMatchObject({ curated: false, owner: bidder.address, firstSale: "sold", artistId, listing: { status: "active", artistId, partner: editions } });
    expect(sold.royalty.rate).toBe(5_000);
    expect((await readWorkItem(publicClient, instance, ref))?.item).toEqual(work.item);

    // An edition sale nobody bid in settles with nothing sold; a sale that is settled cannot be abandoned.
    await travelPast((await readEditionSale(publicClient, instance, ref))?.endTime ?? 0n);
    const venue = { auction: instance.addresses.independentEditionAuction, saleId: edition.saleId };
    expect((await settleEditionSale(artist, instance, venue)).settled).toBe(true);
    await expect(abandonEditionSale(artist, instance, venue)).rejects.toThrow();

    // An unsold work stays in the auction and can be offered again after the delay.
    const unsold = await make("Unsold", false);
    await approveIndependentItem(artist, instance, { token, item: unsold.item, royaltyRate: 0 });
    const second = await startIndependentSale(artist, instance, { token, ...unsold });
    const unsoldRef = { token, tokenId: second.tokenId };
    const ended = await readSale(publicClient, instance, unsoldRef);
    await travelPast(ended.endTime);
    await settleSale(bidder, instance, unsoldRef);
    const waiting = await readWork(publicClient, instance, unsoldRef);
    expect(waiting.owner).toBe(instance.addresses.englishAuction);
    expect(waiting.firstSale).not.toBe("sold");
    await expect(restartSale(bidder, instance, unsoldRef)).rejects.toThrow();
    await travelPast(ended.endTime + BigInt(ended.restartDelay));
    await restartSale(bidder, instance, unsoldRef);
    expect(await readSale(publicClient, instance, unsoldRef)).toMatchObject({ state: "active", bidder: null });
    expect((await readSaleHistory(publicClient, instance, unsoldRef)).starts).toBe(2);
  });
});
