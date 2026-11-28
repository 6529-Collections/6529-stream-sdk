// SPDX-License-Identifier: Apache-2.0
/**
 * Reads one work from the Sepolia r10 test instance and prints what the chain says about it.
 * Read-only: no wallet, no transaction.
 *
 *   npm run example:read-work            # token 2 of the curated Stream contract
 *   npm run example:read-work -- 5       # another token
 *   SEPOLIA_RPC_URL=https://... npm run example:read-work
 *
 * Every hash printed with "verified" was recomputed here from the data and compared with the
 * value the contracts store.
 */
import { createPublicClient, formatEther, http } from "viem";
import { sepolia } from "viem/chains";

import { SAMPLE_TOKEN_ID } from "./sample.js";
import {
  DENOMINATOR,
  ITEM_KIND,
  PARTY_ROLE,
  fetchRecord,
  fetchWorkFile,
  readEditionSale,
  readSale,
  readSaleHistory,
  readSplit,
  readWork,
  readWorkFiles,
  readWorkItem,
  sepoliaR10,
  type StreamInstance,
} from "../src/index.js";

const instance: StreamInstance = sepoliaR10;
const tokenId = process.argv[2] ? BigInt(process.argv[2]) : SAMPLE_TOKEN_ID;
const rpcUrl = process.env["SEPOLIA_RPC_URL"] ?? "https://ethereum-sepolia-rpc.publicnode.com";

const client = createPublicClient({ chain: sepolia, transport: http(rpcUrl), batch: { multicall: true } });

const percent = (share: number) => `${(share / DENOMINATOR) * 100}%`;
const time = (seconds: bigint) => (seconds === 0n ? "-" : new Date(Number(seconds) * 1000).toISOString());

async function main(): Promise<void> {
  console.log(`6529 Stream, instance ${instance.name} (chain ${instance.chainId}), token ${tokenId}\n`);

  const work = await readWork(client, instance, { tokenId });
  console.log("The work");
  console.log(`  item hash     ${work.itemHash}`);
  console.log(`  artist        ${work.artistId} (root ${work.artist?.root ?? "unknown"})`);
  console.log(`  collection    #${work.collection.id} "${work.collection.name}", number ${work.serial} of ${work.collection.minted}`);
  console.log(`  kind          ${work.kind === ITEM_KIND.EDITION_MASTER ? "edition master" : "original"}`);
  console.log(`  owner         ${work.owner ?? "none (burned)"}`);
  console.log(`  first sale    ${work.firstSale}`);
  console.log(`  royalty       ${percent(work.royalty.rate)} to ${work.royalty.receiver}${work.royalty.locked ? " (locked)" : ""}`);
  console.log(`  license       ${work.license?.spdxId ?? "(record not open)"}`);
  console.log(`  record        ${work.record.opened ? "open" : "not open"}, ${work.record.onChainComplete ? "complete on chain" : "not complete on chain"}`);

  const found = await readWorkItem(client, instance, { tokenId });
  if (found) {
    console.log(`\nThe item it was minted from (verified against the item hash, found in the ${found.source})`);
    found.item.parties.forEach((party) => {
      console.log(`  party         ${party.account} (${party.role === PARTY_ROLE.ARTIST ? "artist" : "collaborator"})`);
    });
    console.log(`  content hash  ${found.item.contentHash}`);
    console.log(`  editions      ${found.item.kind === ITEM_KIND.EDITION_MASTER ? (found.item.edition.maxCount === 0 ? "no cap" : `at most ${found.item.edition.maxCount}`) : "none"}`);

    const split = await readSplit(client, instance, found.item.payees);
    console.log(`\nThe seller vault ${split.wallet}`);
    for (const payee of split.payees) {
      const who = payee.kind === "address" ? payee.paidTo : `artist ${payee.artistId} (paid at ${payee.paidTo ?? "an account not created yet"})`;
      console.log(`  ${percent(payee.share).padEnd(6)} ${who}: released ${formatEther(payee.released)} ETH, can release ${formatEther(payee.releasable)} ETH`);
    }
  } else {
    console.log("\nThe item could not be found in the range scanned.");
  }

  const files = await readWorkFiles(client, instance, { tokenId });
  console.log("\nFiles");
  for (const file of files) {
    console.log(`  ${file.fileId}`);
    console.log(`    ${file.mimeType}, ${file.length} bytes, sha256 ${file.sha256}, ${file.onChain ? "on chain" : "not on chain"}, ${file.locators.length} other copies`);
  }
  if (files.length > 0) {
    const primary = await fetchWorkFile(client, instance, { tokenId });
    console.log(`  primary file fetched from ${primary.source}: ${primary.bytes.length} bytes, verified against its manifest and file ID`);
  }
  if (work.record.opened) {
    const record = await fetchRecord(client, instance, work.record.recordFileId);
    console.log(`  record (verified): ${JSON.stringify(record)}`);
  }

  const sale = await readSale(client, instance, { tokenId });
  const history = await readSaleHistory(client, instance, { tokenId });
  console.log("\nThe 1/1 sale");
  console.log(`  state         ${sale.state}`);
  console.log(`  top bid       ${formatEther(sale.bid)} ETH${sale.bidder ? ` by ${sale.bidder}` : ""}`);
  console.log(`  ends          ${time(sale.endTime)}`);
  console.log(`  bids          ${history.bids.length}`);
  if (history.settlement) {
    console.log(`  settled       ${history.settlement.buyer ? `sold for ${formatEther(history.settlement.price)} ETH` : "unsold"}`);
  }

  const edition = await readEditionSale(client, instance, { tokenId });
  if (edition && work.kind === ITEM_KIND.EDITION_MASTER) {
    console.log("\nThe edition sale");
    console.log(`  status        ${edition.status}`);
    console.log(`  cap           ${edition.maxCount === 0 ? "none" : edition.maxCount}`);
    console.log(`  bids          ${edition.bidCount}`);
    if (edition.clearing) {
      console.log(`  result        ${edition.clearing.count} ${edition.clearing.count === 1n ? "copy" : "copies"} at ${formatEther(edition.clearing.price)} ETH each`);
    }
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
