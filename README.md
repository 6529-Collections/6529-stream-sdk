# 6529 Stream SDK

6529 Stream SDK is the reference TypeScript library for 6529 Stream. With it a site reads a work, shows it, verifies it and uses the contracts. It is built on [viem](https://viem.sh) and holds no React, Next.js or website code.

> **Status:** the library and the contracts it targets are pre-audit and run on the Sepolia test network only, and the library refuses a chain that is not a test network. Version 0.4.0 reads the Sepolia r13 instance and no earlier one. `npm view @6529-collections/stream-sdk version` prints the version npm has.

## What the library is for

The 6529 Stream contracts live in [6529-Collections/6529-stream](https://github.com/6529-Collections/6529-stream). A marketplace, a wallet, 6529.io and your own site all need the same code to show and use the works correctly, so that code is published here, on its own.

The code is also published to be reviewed. A wrong hash or a wrong signature in a frontend can cost a user as much as a fault in a contract. Every read, action, hash and signed message names the contract function it rests on, with a link to the source, and [`docs/reference.md`](docs/reference.md) lists them all.

For signed per-work primary network shares, see [primary sale terms](docs/primary-sale-terms.md). The additive `buildCreatorItem`, `encodePrimaryTerms`, `decodePrimaryTerms` and `previewPrimaryProceeds` helpers prepare and inspect terms for upgraded contracts; the Sepolia r13 instance and its generated ABIs still describe the earlier deployment. Call `assertPrimaryTermsSupported(instance, item)` before requesting a vote preview or signature. Check the creator and network percentages before signing; preview amounts only from an actual paid price after settlement.

## Show a work

You need Node 22.13 or later. Install the library and viem:

```sh
npm install @6529-collections/stream-sdk viem
```

The package is prebuilt ES modules with type declarations, and it has no install script. viem is a peer dependency (`^2.21.0`). CI type-checks the built package with viem 2.21.0, viem 2.52.2 and the latest viem.

The example below reads Sepolia r13, the instance that version 0.4.0 adds ([`CHANGELOG.md`](CHANGELOG.md)). Print the version npm installed:

```sh
npm ls @6529-collections/stream-sdk
```

If it prints a version before 0.4.0, the example stops with an error that names `sepoliaR13`. Update to the latest version:

```sh
npm install @6529-collections/stream-sdk@latest viem
```

A new version is on `main` for a short time before it is on npm. Until then, `npm install github:6529-Collections/6529-stream-sdk viem` installs `main` and builds the library during the install.

Save this as `work.mjs` and run `node work.mjs`:

```js
import { createPublicClient, http } from "viem";
import { sepolia } from "viem/chains";
import { readWorkPage, sepoliaR13 } from "@6529-collections/stream-sdk";

// Name an RPC you trust (see "What verified means") that serves the chain's old logs (see
// "The RPC provider you need"), and let viem batch the reads. SEPOLIA_RPC_URL names yours:
// one URL. The keyless endpoint below prunes old logs on some of its nodes.
const client = createPublicClient({
  chain: sepolia,
  transport: http(process.env.SEPOLIA_RPC_URL ?? "https://ethereum-sepolia-rpc.publicnode.com"),
  batch: { multicall: true },
});

const page = await readWorkPage(client, sepoliaR13, { tokenId: 1n }); // the sample work: examples/sample.ts

console.log(page.record.parsed?.name, "by artist", page.work.artistId);
console.log("first sale:", page.work.firstSale, "| checks:", page.checks);
const art = page.files[0];
console.log(art.mimeType, art.check.status, art.bytes ? `${art.bytes.length} bytes, show as ${art.display.kind}` : "no bytes: do not show it as verified");
```

At 10:55 UTC on 15 December 2026 the script printed this, with version 0.4.0:

```text
Harbor Lights by artist 97693418840972508038802479160524525996199882267n
first sale: none | checks: {
  itemMatchesToken: true,
  contentMatchesPrimaryFile: true,
  filesMatchItem: true,
  splitMatchesMint: true,
  filesVerified: true
}
image/svg+xml verified 4425 bytes, show as svg
```

Token 1 of r13 is "Harbor Lights", a 1/1 whose art is an SVG stored on chain. Every check in `checks` is true, and the art's 4,425 bytes come from the chain and match the hash the token stores.

Without `SEPOLIA_RPC_URL` the script asks a keyless public endpoint. Once that endpoint no longer serves r13's logs, the script stops with a `HistoryUnavailableError`, and it needs a provider of your own.

`first sale: none` says that no sale of the work has settled. Its sale takes bids until 02:16:48 UTC on 16 December 2026, or later if a bid in the last 15 minutes moves the end. When the script ran, the top bid was 0.0525 ETH (`page.sale.bid`). After someone settles a sale that has a bid, the same line reads `first sale: sold`.

The script's last line also covers a file that cannot be fetched. `readWorkPage` reports a file that was registered and never stored as `unavailable`, with `checks.filesVerified` false.

The library holds r13 only. Version 0.3.0 reads the two earlier instances, Sepolia r12 and Sepolia r10 ([`CHANGELOG.md`](CHANGELOG.md)).

`readWorkPage` returns the work's facts, the item it was minted from, its files with their bytes, and its record, license, royalty, vaults, sale and edition sale. `checks` says what was checked, and `sources` names the contract and function behind each part. The page asks the token for its facts once, at one block (`page.blockNumber`), and computes each check from the parts it returns.

The repository also holds four runnable examples:

```sh
git clone https://github.com/6529-Collections/6529-stream-sdk
cd 6529-stream-sdk
npm install
npm run example:read-work      # a work, printed as text
npm run example:work-page      # all of readWorkPage, as JSON
npm run example:network        # how the instance is governed
npm run example:wallet -- status
```

`SEPOLIA_RPC_URL` chooses the RPC for every example. The wallet example also needs `STREAM_TEST_KEY`, a throwaway Sepolia test key, and stops with a message that says so when the variable is not set.

To build pages on the library, read [`docs/using-from-a-site.md`](docs/using-from-a-site.md). It gives the shape of `readWorkPage`, the rules for showing files, and what to show a signer.

## The RPC provider you need

Most reads of a work look up events: the transaction that minted it, the item it was minted from, the edition's original cap, the bids and the settlement, the payees of a vault. The library scans those events from the instance's start block (`instance.startBlock`) to the latest block, so **the RPC provider must serve logs back to that block**.

Some providers prune old history (EIP-4444) and answer a request for older logs with error 4444, "pruned history unavailable". A public endpoint can be a mix of nodes, so the same request works one time and fails the next.

- The library repeats a refused log request up to three more times, which helps when only some of the provider's nodes have pruned. If the provider still refuses, the read throws a `HistoryUnavailableError` (`code: "HISTORY_UNAVAILABLE"`) that carries the block range refused.
- Use a provider that keeps full log history: an archive node, or a full node that has not pruned logs. With viem's `fallback` transport you can name a second one.
- A provider can also cap the block range of one log request. The library asks for 40,000 blocks a request unless you pass `blockWindow`. A read with a smaller window sends more requests: one for each window of blocks, for each of its event queries. The page of the sample work has nine event queries.
- On 15 December 2026 two keyless public endpoints each did one of these. `sepolia.gateway.tenderly.co` refused a log request over 1,400 blocks ("Block range too large"). A read that needed 216 log requests with `blockWindow: 1_400n` got error 429 from it after about 60. `ethereum-sepolia-rpc.publicnode.com` served the logs of r13, deployed that day, and answered "pruned history unavailable" to most requests that reached back five days. For an instance older than a few days, use a provider of your own.
- Reads of current state use no logs and work on any provider: `readWork`, `readSale`, `readEditionSale`, `readSplit`, `readWorkFiles`, the account reads and the file fetches.
- These scan events and need the history: `readWorkPage`, `readWorkItem`, `readWorkMint`, `readSaleHistory`, `readEditionBids`, `readEdition` (for the original cap), `readWorks`, `readStatements`, `readVault`, `readRoyaltyVault`, `readEarlierRoyaltyVaults` and `readNetwork` (for scheduled calls).

Every read that scans events takes two options that help with a pruning provider (`LogScanOptions`):

- `logClient` is a second viem client, used for the log requests only. The read's own client serves the current state, and the log client is an RPC that keeps the history.
- `logSource` answers the event queries in place of a fresh scan. `createLogCache()` makes one. It keeps each query's logs in memory, and on the next call it scans only the blocks since, plus the last 12 again in case a block was replaced. Pass the same cache to every read of a page. A source of your own, such as an indexer or logs the page holds, receives each query and a `scan` function for the part it lacks.

```ts
const logSource = createLogCache();
const page = await readWorkPage(client, sepoliaR13, { tokenId: 1n }, { logSource, logClient });
```

`readWorkPage` reads the work's facts, its record and its file list at one block: the latest block number the provider reports when the call starts. A provider made of several nodes can answer that number from one node and a read from another that has not seen the block yet. The library repeats such a read up to three more times, a little later each time.

The examples and the live tests use the list in `examples/rpc.ts`, or the URL (or URLs, separated by commas) in `SEPOLIA_RPC_URL`.

## What verified means

The library checks data against the hashes the contracts store. It does not check your RPC.

The library proves four things locally, whatever the source of the data:

- a file's bytes match its file ID, because every chunk's keccak256, the length, the encoding, the MIME type and the SHA-256 all hash to the ID;
- an item hashes to an item hash;
- a media list hashes to the item's media hash;
- a payee list derives a vault address.

The library therefore does not trust a gateway (Arweave, IPFS) for a file's bytes: it detects a wrong answer and skips it. A gateway can still fail to serve the file, and it sees the address of whoever fetches.

A file ID commits to a manifest, and the content store does not recompute the SHA-256 a manifest declares. A manifest can therefore list the chunks of one file and declare the SHA-256 of another. Once a source shows that, the library returns no bytes for the file and tries no further source.

The chain's chunks are checked against the chunk hashes and against the SHA-256. So are a gateway's bytes for a file stored as it is. The decoded media of a gzip or base64 file from a gateway is checked against the SHA-256 alone. The default order reads the chain first, and `sources: ["onchain"]` reads nothing else.

The library takes from your RPC which file IDs, item hash, owner, sale state and locators belong to a token. An RPC that lies about those can present a different, self-consistent work, and every check above still passes. Only a light client removes that trust, and the library has none.

"Verified" in this library therefore means consistent with what the chain holds, as your RPC reports it. Use an RPC you trust, or read through two and compare.

**A verified file can still run code in your page.** The content store accepts any file type, including SVG, HTML and JavaScript. `displayAdvice(mimeType)`, and `display` on every file of `readWorkPage`, says how to show a file without giving it power over your page:

| Kind | Show it |
| --- | --- |
| `image` | In `<img>`, from a blob or data URL |
| `svg` | Only in `<img>`. Never inline it, never set it as `innerHTML`, never open it as a document from your own origin |
| `document` (HTML, scripts) | Only in an `<iframe sandbox="allow-scripts">`, without `allow-same-origin`, from a blob or `srcdoc` |
| `media` | In `<audio>` or `<video>` |
| `text` | As text, never as HTML |
| `download` | Offer it as a download |

Text from a record, a collection name, a statement URI or token metadata is whatever its author wrote: escape it. The default gateways (`arweave.net`, `ipfs.io`, `dweb.link`) are public services that see the IP address of whoever fetches. To keep that address from them, pass your own in `gateways`.

## The parts

### 1. Addresses, ABIs and protocol strings

[`scripts/generate.mjs`](scripts/generate.mjs) writes [`src/generated/`](src/generated), and nobody types it by hand.

- Addresses, the chain ID, the start block and the network account come from an instance's deployment record and genesis file in the contracts repository. The library's one instance is Sepolia r13 ([`deployments/11155111/core-1797299760.json`](https://github.com/6529-Collections/6529-stream/blob/3fe85abc60f6c0b018bfa3bc3804d8770d2b15ed/deployments/11155111/core-1797299760.json)), exported as `sepoliaR13` and as `latestInstance`.
- The library has one set of ABIs: those of the commit its newest instance was deployed from (the record's `sourceCommit`). The generator checks each against the SHA-256 in that commit's `abi/manifest.json`, and checks the two merged edition-auction ABIs entry by entry against the two manifest files they are merged from.
- An earlier instance stays in the library only while every function the library calls kept its shape. r13's code changed the answers of two such functions: `editionOf` of the editions contracts gained `royaltyRateLocked`, and `itemOf` of the Independent Stream registry gained `approver`. r12 and r10 answer in the earlier shapes, so version 0.4.0 holds neither. Version 0.3.0 reads both.
- The protocol's own strings (`instance.protocol`) are each signing contract's EIP-712 domain name and version, the labels that start each hash, and the module slots. The generator reads them out of the Solidity source at `sourceCommit`, found by identifier, so they belong to an instance and the library hard-codes none of them. If a later instance is built from source that spells them differently, generating it picks that up. The tests compare each domain with what the deployed contract reports about itself.
- Every deployed contract is listed with its source (`instance.contracts`, `contractAt(instance, address)`): the address, the Solidity contract and its source file at `sourceCommit`, with a URL. A page can link every fact and action to the code without keeping its own list.
- The governance table (`instance.governance`) holds the roles, their holders at genesis, the role and wait of every governed function, and the settings.

Every read and every action checks that the client is on the instance's chain (`assertInstanceChain`) before it sends anything or returns a result. The library asks a client with an account every time, because a browser wallet can switch network between two steps. It also names the chain when it sends a transaction, so viem refuses a send on another chain. The library and the generator both refuse an instance that is not on a test network.

The library asks a client without an account once. If you build such a client on a wallet's provider, give it an account or make a new client when the wallet switches.

r13 has a test-only **open gate** (`sepoliaR13.openGate`, the `SepoliaOpenGate` contract). With the gate open nothing is curated: every package anyone submits is approved. The gate lets anyone try the curated flow on Sepolia. It is not part of the protocol, and the functions that use it say so in their names (`createCollectionThroughGate`, `registerPackageThroughGate`).

To generate again, run the script in this repository and name a checkout of the contracts repository with `--contracts`. The script reads only the checkout's git history:

```sh
node scripts/instances.mjs --contracts ../6529-stream          # every instance in scripts/instances.mjs
node scripts/instances.mjs --contracts ../6529-stream --check  # compare, write nothing
```

When nothing differs, the check prints `generate: src/generated/ matches`, with the number of files, and `instances: src/generated/instances.ts matches`. It exits 1 when something differs.

A new instance is one entry in [`scripts/instances.mjs`](scripts/instances.mjs): its name, record, flows file and commit. The script also generates its constant, the list `instances` (by name) and `latestInstance`. [`docs/publishing.md`](docs/publishing.md#a-new-instance) lists what the tests of a new instance need.

The Sepolia r14 test deployment is listed in `OPT_IN_INSTANCES` from its confirmed record and exported as `sepoliaR14`, in `optInInstances`, and at `@6529-collections/stream-sdk/instances/sepoliaR14`. It supports signed primary network shares while `instances`, `latestInstance` and the r13 ABI set remain unchanged. Additional opt-in deployments must keep the ABI shapes of calls this SDK makes.

Another deployment of the same code, such as a local chain or a fresh test deployment from the same commit, needs no generation. `instanceFromRecord(sepoliaR13, record, { name, network })` takes every address from the deployment record.

`defineInstance(sepoliaR13, { name, chainId, startBlock, network, addresses, protocol })` is for a deployment of other code that you still want to read, such as an older test instance. You give its addresses and the names its contracts were compiled with (`protocol`, only the parts that differ). The ABIs stay this release's, so a call that deployment lacks fails. The hashes and signing domains follow the names you give. Before you rely on them, check one hash against that deployment's own view function. `defineInstance` has unit tests and has not been run against a second deployment.

Each contract's ABI is its own module (`@6529-collections/stream-sdk/abis/Stream6529`), and the package is marked free of side effects, so a bundler keeps only what a page uses.

On every pull request, CI regenerates `src/generated/` from the contracts repository and fails if it differs. The generator checks every ABI, the test gate's included, against the SHA-256 the contracts repository's own manifest gives for it.

### 2. Hashing and signing

The library has one implementation of every hash and every signed message the contracts check. The functions whose result depends on the protocol's strings take them as their first argument (`itemHash(instance.protocol, item)`), and signatures take their domain from `signingDomains(instance)`.

| Function | What it is | Contract |
| --- | --- | --- |
| `itemHash`, `mediaHash`, `licenseKey` | An item's identity, the hash of its media list, a license's key | `StreamHashing` |
| `itemLeaf`, `packageTree`, `isPackageItem` | The package root every party signs, and each item's proof | `StreamHashing.leaf`, `isItem` |
| `manifestId`, `prepareFile` | A file's ID in the content store, from its chunks | `ContentStore.manifestId` |
| `saleId`, `statementSubjectKey` | Sale IDs and statement subjects | `EnglishAuction.saleIdOf`, `StatementLog.subjectKey` |
| `listingSubject`, `independentConsent` | What an Independent Stream consent covers | `IndependentStreamRegistry.listingSubject`, `Core.independentConsent` |
| `workStateHash` | The state a change to a work is signed for | `WorkRules.workStateHash` |
| `royaltyPayees` | The payee list of a work's royalty vault | `Splits.royaltyPayees` |
| `packageAcceptanceTypedData`, `moveToStreamTypedData` | A party accepts a package, and the creator moves an item to Stream | `PackageRegistry` |
| `packageApprovalTypedData` | A curation signer approves a package | `Eip712CurationVerifier` |
| `artistRegistrationTypedData`, `consentTypedData`, `identityChangeTypedData`, `replacementAcceptanceTypedData` | Account messages | `Accounts` |
| `relicenseTypedData`, `royaltyRateChangeTypedData`, `renouncePowersTypedData` | Changes to a work | `WorkRules` |
| `releaseAuthorizationTypedData` | A payee lets someone relay a vault release | `SplitLedger` |
| `statementAuthorizationTypedData` | A signed statement | `StatementLog` |
| `encodeStreamMintRequest`, `encodeIndependentMint`, `encodeCuratedEditionOpen`, `encodeIndependentEditionOpen`, `encodeIndependent721Config`, `encodeIndependentEditionsConfig` | The byte encodings the contracts take as opaque `bytes` | see each function |

Each `...TypedData` function returns typed data for viem's `signTypedData` or `hashTypedData`.

#### The package tree

The package tree has one layout here: OpenZeppelin's `StandardMerkleTree`, the one the contracts' hashing library names. The leaves `keccak256(itemHash)` are sorted ascending and each parent is the sorted-pair hash of its two children, so the order of the items does not change the root. The contract accepts any sorted-pair tree, so two tools can compute different valid roots for the same items. A tool that wants the root this library computes uses this layout. The tests check it against `@openzeppelin/merkle-tree`.

#### How the hashes and signatures are tested

[`vectors/SdkVectors.t.sol`](vectors/SdkVectors.t.sol) is a Foundry test that runs inside the contracts repository on the fully deployed test stack. It prints every hash, digest and encoding the Solidity code produces. A signed message becomes a vector only after the real contract accepted the signature, or its digest came from the contract's own view function. The result is one file for each instance: today [`test/vectors/sepolia-r13.json`](test/vectors/sepolia-r13.json). It records the commit it came from.

[`test/solidity-vectors.test.ts`](test/solidity-vectors.test.ts) checks the TypeScript against every value of each file. Digests must be equal, and signatures made with the vectors' test keys must be equal byte for byte. `npm run vectors` produces the file again, as [`vectors/README.md`](vectors/README.md) describes. CI does not run Foundry, so it trusts the committed file. The live suite, which runs daily, compares the same digests with the deployed contracts.

#### Rules for signing

The library keeps these rules, and your own signing code must keep them too:

- Do not sign a hash an RPC supplied. The library computes every hash that goes into a signature locally, from values the signer can see.
- Deadlines come from the chain's clock (`chainDeadline`), never from the computer's. The block time itself comes from the RPC, so the library refuses it when it is more than a day from the computer's clock. A wrong answer therefore cannot stretch a signature's life by more than a day.
- A vault's address in a signature is computed locally (`vaultAddress`). It follows from the payee list alone, and the ledger's answer must agree.

### 3. Reads

| Function | What it answers |
| --- | --- |
| `readWorkPage` | What a page about one work shows, in one call: the work, its item, files, record, metadata, vaults, sale and edition, with what was checked and the source of each part |
| `readWork` | A work's facts as the chain holds them now: item hash, creator, collection, kind, seed, owner, royalty, license, record, files, and how its first sale ended |
| `readWorkItem` | The full item it was minted from (parties, payees and shares, license, sale and edition terms), checked against the item hash the token stores |
| `readWorkMint` | The mint's facts: content hash, package root, seller vault, the start transaction |
| `readWorkFiles` | Each file's hash, size, type, whether it is on chain, and its Arweave and IPFS copies |
| `readWorks` | The works of a contract, a collection or a creator |
| `readTokenMetadata`, `readContractMetadata` | What marketplaces and wallets see: `tokenURI` and `contractURI`, parsed. Compare it with what you show |
| `parseRecord` | The known keys of a descriptive record, typed |
| `readEdition` | The edition of a master: copies minted, the sealed maximum, the creator's original cap (from the creation event), its royalty and whether the rate is locked, a holder's balance |
| `readSplit`, `readVault`, `readRoyaltyVault`, `readRoyalty` | The seller vault and what each payee can release, any vault by address, the royalty vault, and a royalty for a price |
| `readEarlierRoyaltyVaults` | The royalty vaults a work had before the network lowered its share of the royalties, and what each still holds |
| `readEscrow`, `readNetworkVaults` | What the revenue escrow holds for an account, and the network's fee vault and museum vault |
| `readSale`, `readSaleHistory` | The 1/1 auction's state, top bid, end time and minimum bid, and its bids and settlement |
| `readEditionSale`, `readEditionBid`, `readEditionBids` | The edition auction's status, ladder, units per step, end times and result, and its bids and outcomes |
| `readWorkState` | A work's changeable state, its state hash, renounced powers, a pending finalize notice |
| `readStatements` | The statements made about a token or a package |
| `readArtistId`, `readAccountOf`, `readAccount`, `readIsWallet`, `readPendingChange`, `readIsConsolidated`, `readClaimable` | Accounts, consolidated wallets, and the ETH an account can withdraw |
| `readCollections`, `readGate`, `readPackageStatus`, `previewCuratedItem`, `readListingPlan`, `readMintedToken`, `readIndependentApproval` | What a creation flow checks before it signs or sends |
| `readNetwork` | How the instance is governed (section 6) |

`readWorkPage` leaves out other works by the creator, statements and creator names: the chain holds profile IDs, and names live elsewhere. An edition's sealed maximum is a ceiling on its copies, and `minted` is the count.

The parts of one page belong to one answer of the token. `readWorkPage` reads the work's facts, its record and its file list at one block and returns that block as `blockNumber`. It then reads the item, the mint, the files and the royalty vault for exactly those facts. The sale, the sale history, the vaults' balances, the metadata and the edition are each read at the latest block of their own request. `readWork` takes the same `blockNumber` as an option.

A file whose description cannot be read, and a royalty vault that cannot be read, do not fail the page. The file comes back with its ID and role, null attributes and the error in `check.cause`. The vault comes back null, with the error in `royaltyVaultError`.

The same functions read a creator's own (Independent Stream) contract: pass its address as `token`. `readWork`, `readWorkPage`, `readWorkMint`, `readWorkItem` and `readSale` first ask the instance's Independent Stream registry how it lists that contract. They throw `NOT_LISTED` for a contract the registry never listed: any contract can answer the calls a work is read with. A contract that was delisted still reads, and `listing` on the work and on the sale says so. `served` on the sale says whether the auction still takes bids for the contract.

Sale proceeds and royalties wait in two different vaults. The price of the first sale goes to the work's seller vault, where each payee takes its share (`releaseFromVault`). Royalties from later sales go to a second vault, the royalty vault, which splits them between the network and the seller vault. `readRoyaltyVault` shows it, and `collectRoyalties`, which anyone can send, moves the seller vault's part on. The payees then take their shares as before.

A share does not wait in a vault without limit. Anyone can mark what a payee can release (`SplitLedger.mark`). If the payee has not released up to that level once the unclaimed period has passed (180 days at launch), anyone can send the rest of the marked amount to the network. `readSplit` shows a mark that runs on a payee's ETH share, and the time it is due, as `mark`. The revenue escrow has the same period (`readEscrow`).

When the network lowers its share of a work's royalties, the work gets a new royalty vault. What the vault before it holds stays there. `readEarlierRoyaltyVaults` lists those vaults, and `collectRoyalties` with `vault` set to one of them moves the seller vault's part on.

A sale started with a first bid (`startCuratedSale` with `firstBid`) creates neither vault. Proceeds and royalties are paid to the two addresses all the same and wait there. The ledger releases nothing from an address before its vault is created, and `created` on the answers of `readSplit` and `readRoyaltyVault` says whether it is.

A work can be in that state without `firstBid` too. A start request is public once its transaction is pending, and anyone can send it to the auction itself. `startCuratedSale` then finds the work minted and sends nothing. Its result says in `alreadyStarted` whether the two vaults exist and whether the record is open.

`releaseFromVault`, `releaseFromVaultTo`, `releaseSigned` and `collectRoyalties` create the vault first, in a transaction of its own, and return that transaction as `vaultCreated`. `createVault` creates a vault on its own. `claimMany` creates none: its item of such a vault fails with `WalletNotDeployed`.

### 4. Files

`fetchFile` and `fetchWorkFile` return a file only after its bytes were checked against its file ID.

1. The library reads the file's manifest from the content store and proves it against the file ID: the chunk hashes, length, encoding, MIME type and SHA-256 must hash to the ID (`readManifest`).
2. From the chain, every chunk must match its keccak256 and the decoded file its SHA-256.
3. From Arweave or IPFS, the bytes a gateway answers must have the manifest's SHA-256. The library skips a gateway that answers anything else.

`fetchFile` also returns the manifest the bytes were checked against (`manifest`). Take a file's length and MIME type from it. `readWorkPage` describes a verified file by that manifest.

A manifest whose chunks and declared SHA-256 disagree verifies no bytes. `fetchFile` then throws a `FileVerificationError` and tries no further source. See [What verified means](#what-verified-means).

`fetchRecord` does the same for a work's descriptive record and parses it. At most 8 RPC calls run at once for one file, so a large file does not flood a public RPC.

### 5. Actions

An action is a plain function that takes `{ public, wallet }` and an instance. The two are viem clients, and they can be the same object. Each action simulates its call first and does not send a call whose simulation reverts. It then sends the call and waits for the receipt. If the transaction is mined and reverts, the action throws a `StreamSdkError` with the code `TRANSACTION_REVERTED`. An action whose step is already done sends nothing and says so in its result.

A result that carries a transaction (`Sent`) has two hashes. `hash` is the transaction that was mined, the one `receipt` belongs to. `submittedHash` is the one the wallet answered when the transaction was sent. They differ when the wallet's user raised the fee of the pending transaction: the same call was then mined under a new hash, and the action goes on with it. If the user cancelled the transaction, or put a different call in its place, the action throws a `TransactionReplacedError` (`TRANSACTION_REPLACED`) with both hashes, because the call did not run.

`storeFile`, `settleEditionSale` and `attestFileComplete` send several transactions. When one of them fails after an earlier one was mined, the action throws an `IncompleteActionError` (`ACTION_INCOMPLETE`). It holds the hashes mined so far (`transactions`), the contract function that failed (`failedStep`) and the failure itself (`cause`). The mined transactions stand. Call the action again and it skips what is done. A release that created its vault first throws the same error when the release then fails.

Three results need reading before a page reports success:

- `claimMany` with `continueOnFailure` can be mined with some of its items skipped. `amounts` holds what each item paid, and `failed` lists the skipped items with the ledger's reason.
- `attestFileComplete` answers `complete: true` only when the store's attested prefix (`completeThrough`) is the file's chunk count. It sends `attestComplete` for a file whose chunks are all stored and that nobody attested yet.
- `openRecord` answers `onChainComplete`. With `completed: null`, true says the record was complete already, and false says a file is not stored in full yet.

| Flow | Functions |
| --- | --- |
| Store files | `prepareFile`, `storeFile`, `attestFileComplete` |
| Curated work through the test gate | `createCollectionThroughGate`, `buildItem`, `packageTree`, `registerPackageThroughGate`, `previewCuratedItem`, `acceptPackage`, `signMove`, `startCuratedSale`, `openRecord`, `openCuratedEditionSale` |
| Independent Stream | `deployIndependentContract`, `deployIndependentEditions`, `listIndependentContract`, `approveIndependentItem`, `signIndependentConsent`, `startIndependentSale`, `openIndependentEditionSale`, `openRecord` |
| The 1/1 sale | `placeBid`, `settleSale`, `claimAuctionCredit`, `claimDelivery`, `restartSale`, `settleOrRefund`, `withdrawBid`, `sendRescuedToMuseum` |
| The edition sale | `bidEdition`, `raiseEditionBid`, `settleEditionSale`, `claimEditionBid`, `claimEditionBidFor`, `claimEditionCredit`, `abandonEditionSale` |
| The vaults | `createVault`, `releaseFromVault`, `releaseFromVaultTo`, `collectRoyalties`, `claimMany` (batch, through the claim router), `signReleaseAuthorization` and `releaseSigned` (a payee lets someone else send its share), `flushEscrow`, `expireEscrow`, `forwardVault` |
| A work's record | `setRecord`, `finalizeRecord`, `addLocator` |
| Changes that need every party | `signRelicenseConsent`, `signRoyaltyRateConsent` (the network then makes the call), `signRenounce`, `renouncePowers` |
| Accounts | `stageIdentityChange`, `executeIdentityChange`, `cancelIdentityChange` (also contests a replacement), `signReplacementAcceptance` (the new root accepts a replacement by the network) |

The `create` command of [`examples/wallet.ts`](examples/wallet.ts) is a complete, runnable curated flow: it stores the files, registers, accepts, starts the sale and publishes the record. For a work by several parties, give `buildItem` its `collaborators` and `payees`. Every party accepts the package with `acceptPackage`, and each takes its own share from the vault.

#### Checks the actions make

The actions check an item before anyone signs for it. An item that breaks a rule of the registry has payees out of order, a zero share, or a payee who is not a party. The registry approves and accepts such an item all the same. It refuses the item only when its sale starts, without a reason, after every party has signed. `itemProblems` names the broken rule, and `previewCuratedItem` runs the same rules and then asks the registry. `buildItem` runs `itemProblems`, and `acceptPackage` (given the items) and `signMove` run `previewCuratedItem`, before anything is signed.

A creator's own contract has rules of its own: the sale is in ETH, an item has up to 64 payees, and the first party is the creator the contract is listed for. `itemProblems` checks the first two with `independent: true`. It checks the first party only when it is also given `artistId`, the creator ID of the contract's listing. `approveIndependentItem` and `signIndependentConsent` read that listing and run the check with its creator ID before anything is signed or sent.

The registry uses a creator's approval of an item only while the wallet that approved it is a wallet of the creator's account. `readIndependentApproval` names that wallet (`approver`) and says whether the approval is in force (`inForce`). `approveIndependentItem` sends the approval again when the stored one is no longer in force, and `signIndependentConsent` refuses to sign for one.

`vaultAddress` and `vaultAddressOf` refuse a payee list the ledger would create no vault for, with the ledger's own error name as `contractError`. The ledger never creates a vault at the address of such a list.

The check for a work that is minted already compares the item hash. A token contract mints a content hash once. The same image minted elsewhere can belong to another work, because another creator or collection makes another item. `readMintedToken` adopts a token only when its item hash is this item's, and otherwise stops with `CONTENT_ALREADY_MINTED`.

The actions read a creator ID and never assume it. A new account's ID is its wallet's address as a number. An account keeps its ID when its root is replaced, and a wallet can act for an account through consolidation without being its root. `readAccountOf` is the one function that answers "whose wallet is this". The contracts answer that only for a root, so for a consolidated wallet `readAccountOf` checks the accounts the caller names. Deploying a creator's own contract from a consolidated wallet needs the account's `artistId` passed in.

The actions apply the contracts' size limits before anything is signed or sent. `buildItem` refuses a media list of more than 32 files. `startCuratedSale`, `startIndependentSale` and `openRecord` refuse a media list that no record can list for the item. Such a list has more than 32 files, a primary file that is not first, a first file that is not the item's content, or a hash other than the item's `mediaHash`. `prepareFile` and `storeFile` refuse a file the content store cannot register, and `storeFile` simulates `registerManifest` before it writes the first chunk. `previewCuratedItem` refuses a proof of more than 32 nodes. The limits are exported by name: the bounds of `Limits.sol`, such as `MAX_MEDIA_FILES` and `MAX_PROOF_DEPTH`, and the content store's `CHUNK_SIZE`, `MAX_CHUNKS` and `MAX_MIME_LENGTH`.

A listing is signed for the share the creator was shown. `listIndependentContract` takes the network's share the creator agreed to, and signs nothing if the chain now says another.

A payee named by creator ID is paid at its account's payout address, and only that address can send the release. `readSplit` says for each payee where the money goes and who can send (`paidTo`, `canRelease`), and `releaseFromVault` refuses another caller with the reason. From another wallet, the payout address signs (`signReleaseAuthorization`) and anyone sends (`releaseSigned`). The signer states the amount. The ledger reads the largest `uint256` as "everything releasable", so `signReleaseAuthorization` refuses that number as an exact amount: pass `"all"` to sign for everything.

The actions send ETH only to the instance's own contracts. The edition actions refuse an auction address that is not one of the instance's two.

#### Your own sender and signer

An action sends and signs through the wallet client. A site with its own way of doing both (a step runner, a transaction status line, signatures kept across a reload) adds two functions to the clients, and every action uses them:

```ts
const clients: StreamClients = {
  public: publicClient,
  wallet: walletClient,
  // Each transaction, complete: to, data, value, and the call it encodes. Answer its hash.
  sendTransaction: (request) => mySender.send(request),
  // Each EIP-712 message. Answer a signature: a new one, or one kept for this same message.
  signTypedData: (request) => mySigner.sign(request.typedData),
};
```

The action still makes the chain check, the reads and the simulation before each send, and it waits for the receipt. A call whose simulation reverts never reaches your sender. Check a kept signature with `isSignedBy` before you answer with it. `txRequest` builds the same request shape for a call of your own.

The action asks the wallet client for its chain once more immediately before it hands a transaction or a message to your function, and refuses another chain with `WrongChainError`. It cannot see what your sender does with the request: the sender must send exactly that request, on `request.chainId`, and check the chain itself as it sends.

Add `onTransactionSubmitted` to record each transaction as soon as its hash is answered, before the action waits for the receipt. A site that keeps the hash there still has it when the wait fails or the page closes. The action does not wait for the listener, also when it is async, and a failure of it does not stop the action:

```ts
const clients: StreamClients = {
  public: publicClient,
  wallet: walletClient,
  onTransactionSubmitted: ({ hash, request }) => myStatusLine.add(hash, request.functionName),
};
```

#### Errors

The library throws `StreamSdkError`s, each with a stable `code` (`StreamErrorCode`). A revert of a contract comes through as viem's error, with the contract's own error name. `describeError(error)` gives one answer for anything thrown: the library's `code`, the contract's error name, and whether the wallet's user refused. The contract's error name is in `contractError`, which is also set on a library error that stands for a contract's refusal. `isStreamSdkError(error, code)` recognizes a library error without `instanceof`, so it also works on a site that loads two copies of the library.

#### Signatures

The contracts accept a plain wallet's signature in two forms only: 65 bytes with `v` 27 or 28, or the 64-byte ERC-2098 compact form. Both need a low `s`. `ecdsaSignatureProblem` says why the contracts would refuse a signature, and `isSignedBy` checks a stored signature against the wallet expected, before it is used. A contract wallet's signature can only be checked on chain.

#### Content that was minted before

A token contract mints a content hash once. After a burn the content mints again only when the network has released it, for the creator the release names, and never from the burned item. `readContentState` reads that rule. `readMintedToken` only says whether this item is minted now. Both read a burn only from the token's own `ERC721NonexistentToken` error, and `readWork` reads `owner: null` the same way. Any other failure of that read is thrown as it is.

A burned work keeps its reads. `readWorkMint`, `readWorkItem` and `readWorkPage` answer for a burned token also after its content was released and minted again as another token.

### 6. The network

`readNetwork` is a read-only view of how an instance is governed at the latest block. It returns:

- the network account;
- the modules in force and any waiting to replace them;
- each role and who holds it;
- the role every governed function needs, and its wait;
- the settings;
- the calls scheduled in the access manager, with the time each can run.

The list of what to read comes from the instance's genesis table (`instance.governance`, which is generated). `readNetwork` reads each value from the chain and flags it if it differs from the table.

The access manager cannot list a role's members. The holders `readNetwork` shows are therefore the ones known at genesis, any you name (`extraAccounts`), and every account a `RoleGranted` event names (`readRoleGrants`). It asks the chain about each with `hasRole`.

## How it is tested

| Command | What it checks | Needs |
| --- | --- | --- |
| `npm test` | Every hash, signature and encoding against the Solidity vectors, file verification, the guards and the item rules, once for each instance | nothing |
| `npm run test:live` | For r13: each digest against the view functions of the deployed contracts, and a real work with its page, vaults, metadata and governance | a Sepolia RPC |
| `npm run test:fork` | Every action on a local fork of r13 with throwaway keys, and the wallet example run as a user would run it | `anvil` and a Sepolia RPC |

The fork suite makes the network's own calls (pause, royalty change, relicense, rescue) by impersonating the role holders the governance table names. Where a role has a wait, the suite schedules the call and executes it after the wait.

On every pull request, CI runs:

- the type check, the lint and `npm test`;
- the reference-table check and the build;
- a pack-and-install test from an empty project, and the size report;
- the unit tests on the oldest viem the package allows;
- a type check of the built types with viem 2.21.0 and 2.52.2, beside the latest viem in the pack-and-install test. With 2.21.0 the check allows errors inside that viem's own dependency;
- a regeneration of `src/generated/` from the contracts repository.

The live suite runs daily in its own workflow. No workflow runs the fork suite: a maintainer runs it by hand.

## What is not here yet

- The wallet example is a command-line script. The repository has no app.
- The library supports test networks only. This release has one generated instance, Sepolia r13, and its ABIs. It has no instance for Sepolia r12 or earlier. Version 0.3.0 holds r12 and r10. `defineInstance` reads an earlier deployment with the names you give, and a call whose shape r13 changed fails there.
- The curated flow goes through the test gate. On an instance without one, a curation signer signs the approval. `packageApprovalTypedData` is here, and the signer's tooling is not.
- The library has no actions for calls only the network or a role holder can make: the relicense and royalty calls themselves, pausing, statements, replacing an account's root, and a file's preferred locator. The consents and messages those calls need are here and tested, and `readNetwork` shows who can make them.
- Only releases of ETH are tested. A vault can release another asset (`asset`), and no test covers that.
- The library refuses a file registered with a digest other than SHA-256, because it cannot check one.
- The library has no indexer. Without a `logSource`, an event read scans from the instance's start block, in windows, on every call.
- The source links in the doc comments point at one commit of the contracts repository, the one r13 was deployed from. They change when the library moves to a new instance.

## Reporting a problem

Open an issue for an ordinary bug. Report anything exploitable privately, as [SECURITY.md](SECURITY.md) describes, and never in a public issue.

## License

[Apache License 2.0](LICENSE), with [NOTICE](NOTICE).
