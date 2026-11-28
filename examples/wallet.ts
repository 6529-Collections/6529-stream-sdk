// SPDX-License-Identifier: Apache-2.0
/**
 * A small command-line wallet for the Sepolia r10 test instance: create a work, bid, settle,
 * claim. SEPOLIA ONLY. It refuses any other chain.
 *
 * It signs with the key in the environment variable STREAM_TEST_KEY. Use a throwaway key that
 * holds only Sepolia test ETH. The key is never printed or stored.
 *
 *   npm run example:wallet -- status
 *   npm run example:wallet -- create ./art.svg "A title" "A description"   [--editions 5]
 *   npm run example:wallet -- bid <tokenId> <ETH>
 *   npm run example:wallet -- settle <tokenId>
 *   npm run example:wallet -- claim
 *
 * Without `--send` every command stops after its checks and says what it would do. Add
 * `--send` to sign and send. SEPOLIA_RPC_URL chooses the RPC.
 */
import { readFile } from "node:fs/promises";
import { extname } from "node:path";

import { createPublicClient, createWalletClient, formatEther, http, keccak256, parseEther, toBytes, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { sepolia } from "viem/chains";

import {
  acceptPackage,
  placeBid,
  buildItem,
  cc0License,
  claimAuctionCredit,
  createCollectionThroughGate,
  itemHash,
  openCuratedEditionSale,
  openRecord,
  packageTree,
  prepareFile,
  readArtistId,
  readCc0TextFileId,
  readClaimable,
  readCollections,
  readGate,
  readSale,
  registerPackageThroughGate,
  sepoliaR10,
  settleSale,
  startCuratedSale,
  storeFile,
  type StreamClients,
} from "../src/index.js";
import { testProfile } from "../src/testing.js";

const instance = sepoliaR10;
const MIME: Record<string, string> = { ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".gif": "image/gif" };

const argv = process.argv.slice(2);
const sending = argv.includes("--send");
const editionsAt = argv.indexOf("--editions");
const editionCap = editionsAt === -1 ? null : Number(argv[editionsAt + 1]);
const args = argv.filter((arg, index) => arg !== "--send" && index !== editionsAt && (editionsAt === -1 || index !== editionsAt + 1));

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

const key = process.env["STREAM_TEST_KEY"];
if (!key || !/^0x[0-9a-fA-F]{64}$/.test(key)) fail("Set STREAM_TEST_KEY to a throwaway Sepolia test key (0x and 64 hex characters).");
const account = privateKeyToAccount(key as Hex);
const transport = http(process.env["SEPOLIA_RPC_URL"] ?? "https://ethereum-sepolia-rpc.publicnode.com");
const publicClient = createPublicClient({ chain: sepolia, transport });
const clients: StreamClients = { public: publicClient, wallet: createWalletClient({ account, chain: sepolia, transport }) };

/** Says what a step would do, and does it only with --send. */
async function step<T>(what: string, run: () => Promise<T>): Promise<T | null> {
  if (!sending) {
    console.log(`would: ${what}`);
    return null;
  }
  console.log(`${what} ...`);
  return run();
}

async function status(): Promise<void> {
  const [balance, artist, claimable, gate] = await Promise.all([
    publicClient.getBalance({ address: account.address }),
    readArtistId(publicClient, instance, account.address),
    readClaimable(publicClient, instance, account.address),
    readGate(publicClient, instance, account.address),
  ]);
  console.log(`wallet      ${account.address}`);
  console.log(`balance     ${formatEther(balance)} Sepolia ETH`);
  console.log(`account     ${artist.exists ? `artist ${artist.artistId}` : "none yet (the first accepted package creates it)"}`);
  console.log(`to claim    ${formatEther(claimable.englishAuction)} ETH from outbid 1/1 bids, ${formatEther(claimable.editionAuction)} ETH from edition refunds`);
  console.log(`test gate   ${gate.collections && gate.packages ? "open: anyone can create a curated work" : "closed"}`);
}

async function create(path: string | undefined, name: string | undefined, description: string | undefined): Promise<void> {
  if (!path || !name) fail("usage: create <image file> <title> [description] [--editions <cap, 0 for none>]");
  const mimeType = MIME[extname(path).toLowerCase()];
  if (!mimeType) fail("The image must be .svg, .png, .jpg, .webp or .gif.");
  const bytes = new Uint8Array(await readFile(path));
  // Storing costs gas per byte: this example keeps to small files.
  if (bytes.length > 100_000) fail("Keep the image under 100 KB for this example.");
  const media = prepareFile(bytes, mimeType);
  const record = prepareFile(toBytes(JSON.stringify({ name, description: description ?? "", artists: [account.address], year: new Date().getUTCFullYear() })), "application/json");

  const gate = await readGate(publicClient, instance, account.address);
  if (!gate.collections || !gate.packages) fail("The test gate is closed: curated works cannot be created on this instance right now.");
  const { artistId } = await readArtistId(publicClient, instance, account.address);
  const collections = await readCollections(publicClient, instance, { limit: 1 });
  const newest = collections[0];
  console.log(`file        ${media.fileId} (${bytes.length} bytes, sha256 ${media.sha256})`);
  console.log(`record      ${record.fileId}`);

  if (!sending) {
    console.log("would: store the image and the record, register a one-item package through the gate, accept it, start the 24-hour sale");
    console.log(`would use collection #${newest?.id ?? "(a new one)"} ${newest ? `"${newest.name}"` : ""}`);
    return;
  }
  await storeFile(clients, instance, media);
  await storeFile(clients, instance, record);
  const collectionId = newest?.id ?? (await createCollectionThroughGate(clients, instance, { name: "SDK example", metadataHash: keccak256(toBytes("SDK example")) })).collectionId;
  const { item, media: mediaList } = buildItem(instance.protocol, {
    artist: account.address,
    artistId,
    collectionId,
    primary: { fileId: media.fileId, sha256: media.sha256 },
    recordFileId: record.fileId,
    license: cc0License(await readCc0TextFileId(publicClient, instance)),
    ...(editionCap === null ? {} : { edition: { maxCount: editionCap } }),
  });
  const hash = itemHash(instance.protocol, item);
  const tree = packageTree([hash]);
  console.log(`item        ${hash}`);
  await registerPackageThroughGate(clients, instance, tree.root);
  await acceptPackage(clients, instance, { packageRoot: tree.root, profile: testProfile(account.address) });
  const started = await startCuratedSale(clients, instance, { packageRoot: tree.root, item, proof: tree.proofOf(hash), media: mediaList });
  await openRecord(clients, instance, { tokenId: started.tokenId, item, media: mediaList });
  if (editionCap !== null) await openCuratedEditionSale(clients, instance, { tokenId: started.tokenId, item, packageRoot: tree.root, proof: tree.proofOf(hash) });
  const sale = await readSale(publicClient, instance, { tokenId: started.tokenId });
  console.log(`token       ${started.tokenId} of ${instance.addresses.stream}`);
  console.log(`sale ends   ${new Date(Number(sale.endTime) * 1000).toISOString()}; opening bid ${formatEther(sale.minimumBid ?? 0n)} ETH`);
}

async function bidOn(tokenId: string | undefined, amount: string | undefined): Promise<void> {
  if (!tokenId || !amount) fail("usage: bid <tokenId> <ETH>");
  const ref = { tokenId: BigInt(tokenId) };
  const sale = await readSale(publicClient, instance, ref);
  if (sale.minimumBid === null) fail(`This sale takes no bids (state: ${sale.state}).`);
  console.log(`top bid     ${formatEther(sale.bid)} ETH; a new bid must be at least ${formatEther(sale.minimumBid)} ETH`);
  const sent = await step(`bid ${amount} ETH on token ${tokenId}`, () => placeBid(clients, instance, { ...ref, amount: parseEther(amount) }));
  if (sent) console.log(`sent        ${sent.hash}`);
}

async function settle(tokenId: string | undefined): Promise<void> {
  if (!tokenId) fail("usage: settle <tokenId>");
  const ref = { tokenId: BigInt(tokenId) };
  const sale = await readSale(publicClient, instance, ref);
  if (sale.state !== "ended") fail(`Nothing to settle (state: ${sale.state}).`);
  const sent = await step(`settle the sale of token ${tokenId}`, () => settleSale(clients, instance, ref));
  if (sent) console.log(`sent        ${sent.hash}`);
}

async function claim(): Promise<void> {
  const claimable = await readClaimable(publicClient, instance, account.address);
  if (claimable.englishAuction === 0n) {
    console.log("Nothing to claim from the 1/1 auction.");
    return;
  }
  const sent = await step(`withdraw ${formatEther(claimable.englishAuction)} ETH of outbid bids`, () => claimAuctionCredit(clients, instance));
  if (sent) console.log(`sent        ${sent.hash}, ${formatEther(sent.amount)} ETH`);
}

async function main(): Promise<void> {
  if ((await publicClient.getChainId()) !== sepolia.id) fail("This example runs on Sepolia only.");
  const [command, first, second, third] = args;
  if (command === "status") return status();
  if (command === "create") return create(first, second, third);
  if (command === "bid") return bidOn(first, second);
  if (command === "settle") return settle(first);
  if (command === "claim") return claim();
  fail("Commands: status | create <image> <title> [description] [--editions n] | bid <tokenId> <ETH> | settle <tokenId> | claim.  Add --send to send.");
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
