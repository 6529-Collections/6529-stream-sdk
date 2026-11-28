# 6529 Stream SDK

The reference TypeScript library for 6529 Stream: how to read a work, show it, verify it and use
the contracts. It is built on [viem](https://viem.sh) and has no React, no Next.js and no
website code in it.

> **Status: first release, pre-audit, test network only.** The contracts this library targets
> are pre-audit and run on the Sepolia test network. The library has not been audited either.
> Nothing here claims an audit, production readiness or correctness. It refuses to run against
> a chain that is not a test network. It is not published to npm yet.

## What this is for

The 6529 Stream contracts live in
[6529-Collections/6529-stream](https://github.com/6529-Collections/6529-stream). A contract is only
as useful as how easily others can show and use its works correctly, so the code that does that
is published here, on its own. The 6529.io pages are one consumer of this library, the same as a
marketplace, a wallet or your own site would be.

It is also here to be reviewed. A wrong hash or a wrong signature in a frontend can hurt a user
as surely as a fault in a contract. Every exported function names the contract function it
calls or the rule it implements, with a link to the source.

## Try it

```sh
git clone https://github.com/6529-Collections/6529-stream-sdk
cd 6529-stream-sdk
npm install
npm run example:read-work
```

[`examples/read-work.ts`](examples/read-work.ts) reads one work from the Sepolia r9 instance,
with no wallet and no transaction: its facts, the item it was minted from, its files (fetched
and verified), its sale and its edition sale. Pass a token ID to read another work, and set
`SEPOLIA_RPC_URL` to use your own RPC. `npm run example:work-page` prints the whole of
`readWorkPage` for a work as JSON.

In your own code:

```ts
import { createPublicClient, http } from "viem";
import { sepolia } from "viem/chains";
import { fetchWorkFile, readWork, readWorkItem, sepoliaR9 } from "@6529-collections/stream-sdk";

const client = createPublicClient({ chain: sepolia, transport: http() });

const work = await readWork(client, sepoliaR9, { tokenId: 2n });
const found = await readWorkItem(client, sepoliaR9, { tokenId: 2n }); // verified against work.itemHash
const art = await fetchWorkFile(client, sepoliaR9, { tokenId: 2n }); // bytes verified before they are returned
```

## The parts

### 1. Addresses and ABIs

[`src/generated/`](src/generated) is written by [`scripts/generate.mjs`](scripts/generate.mjs)
and never typed by hand.

- **Addresses, chain ID and start block** come from an instance's deployment record in
  6529-stream. The first instance is Sepolia r9
  ([`deployments/11155111/core-1795840548.json`](https://github.com/6529-Collections/6529-stream/blob/034b31312eea83222b65489d0dad5913bedafb50/deployments/11155111/core-1795840548.json)),
  exported as `sepoliaR9`.
- **ABIs** are the ones of the commit the instance was deployed from (the record's
  `sourceCommit`), each checked against the SHA-256 in that commit's `abi/manifest.json`.
- **The protocol's own strings** (`instance.protocol`): the EIP-712 domain names and the
  labels that start each hash. They are read out of the Solidity source at the instance's
  `sourceCommit`, found by identifier, so they belong to an instance and the library
  hard-codes none of them. If a later instance is built from source that spells them
  differently, generating it picks that up, and the tests check each string against what the
  deployed contracts report.
- **The chain guard.** Every read and every action first checks that the client is on the
  instance's chain (`assertInstanceChain`). A client with an account is asked every time,
  because a browser wallet can switch network between two steps, and the chain is named again
  when a transaction is sent, so viem refuses a send on another chain. An instance that is
  not on a test network is refused outright.

r9 has a test-only **open gate** (`sepoliaR9.openGate`, the `SepoliaOpenGate` contract). With
the gate open nothing is curated: every package anyone submits is approved. It exists so that
anyone can try the curated flow on Sepolia. It is not part of the protocol.

To generate again, from a 6529-stream checkout that has been built with `forge build`:

```sh
npm run generate -- --contracts ../6529-stream --name sepolia-r9 \
  --record deployments/11155111/core-1795840548.json \
  --flows deployments/11155111/flows/r9.json
```

Add `--check` to compare without writing. A new instance is the same command with its own
`--name`, `--record` and `--flows`; nothing else in the library names an instance.

### 2. Hashing and signing

One implementation of every hash and every signed message the contracts check. The functions
whose result depends on the protocol's strings take them as their first argument
(`itemHash(instance.protocol, item)`), and signatures take their domain from
`signingDomains(instance)`.

| Function | What it is | Contract |
| --- | --- | --- |
| `itemHash`, `mediaHash`, `licenseKey` | An item's identity, the hash of its media list, a license's key | `WorksHashing` |
| `itemLeaf`, `packageTree`, `isPackageItem` | The package root every party signs, and each item's proof | `WorksHashing.leaf`, `isItem` |
| `manifestId`, `prepareFile` | A file's ID in the content store, from its chunks | `ContentStore.manifestId` |
| `saleId`, `statementSubjectKey` | Sale IDs and statement subjects | `EnglishAuction.saleIdOf`, `StatementLog.subjectKey` |
| `listingSubject`, `independentConsent` | What an Independent Stream consent covers | `IndependentStreamRegistry.listingSubject`, `Core.independentConsent` |
| `workStateHash` | The state a change to a work is signed for | `WorkRules.workStateHash` |
| `packageAcceptanceTypedData`, `moveToStreamTypedData` | A party accepts a package; the artist moves an item to Stream | `PackageRegistry` |
| `packageApprovalTypedData` | A curation signer approves a package | `Eip712CurationVerifier` |
| `artistRegistrationTypedData`, `consentTypedData`, `identityChangeTypedData`, `replacementAcceptanceTypedData` | Account messages | `Accounts` |
| `relicenseTypedData`, `royaltyRateChangeTypedData`, `renouncePowersTypedData` | Changes to a work | `WorkRules` |
| `releaseAuthorizationTypedData` | A payee lets someone relay a vault release | `SplitLedger` |
| `statementAuthorizationTypedData` | A signed statement | `StatementLog` |
| `encodeStreamMintRequest`, `encodeIndependentMint`, `encodeCuratedEditionOpen`, `encodeIndependentEditionOpen`, `encodeIndependent721Config`, `encodeIndependentEditionsConfig` | The byte encodings the contracts take as opaque `bytes` | see each function |

Each `...TypedData` function returns typed data for viem's `signTypedData` or `hashTypedData`.

**How they are proven.** [`vectors/SdkVectors.t.sol`](vectors/SdkVectors.t.sol) is a Foundry
test that runs inside 6529-stream on the fully deployed test stack. It prints every hash, digest
and encoding the Solidity code produces. A signed message becomes a vector only after the real
contract accepted the signature, or its digest came from the contract's own view function. The
result is [`test/vectors/sepolia-r9.json`](test/vectors/sepolia-r9.json), which records the commit
of 6529-stream it came from. [`test/solidity-vectors.test.ts`](test/solidity-vectors.test.ts)
checks the TypeScript against every value: digests must be equal, and signatures made with the
vectors' test keys must be equal byte for byte. Producing the file again is one command
(`npm run vectors`); see [`vectors/README.md`](vectors/README.md).

Two rules the library keeps, and asks of its users:

- **Do not sign a hash an RPC supplied.** Every hash that goes into a signature is computed
  locally from values the signer can see.
- **Deadlines come from the chain's clock** (`chainDeadline`), never from the computer's.

### 3. Reads

| Function | What it answers |
| --- | --- |
| `readWorkPage` | Everything a page about one work shows, in one call: all of the rows below for that work, its files and record fetched and verified, what was checked (`checks`), and the contract and function behind each part (`sources`). A page about a work needs nothing else |
| `readWork` | A work's permanent facts: item hash, artist, collection, kind, seed, owner, royalty, license, record, files, and how its first sale ended |
| `readWorkItem` | The full item it was minted from (parties, payees and shares, license, sale and edition terms), verified against the item hash the token stores |
| `readWorkMint` | The mint's facts: content hash, package root, seller vault, the start transaction |
| `readWorkFiles` | Each file's hash, size, type, whether it is on chain, and its Arweave and IPFS copies |
| `readSplit`, `readRoyalty` | The seller vault and what each payee can release; a royalty for a price |
| `readSale`, `readSaleHistory` | The 1/1 auction: state, top bid, end time, minimum bid; its bids and settlement |
| `readEditionSale`, `readEditionBid`, `readEditionBids` | The edition auction: status, ladder, units per step, end times, result; bids and outcomes |
| `readArtistId`, `readAccount`, `readIsWallet`, `readClaimable` | Accounts, and the ETH an account can withdraw |
| `readCollections`, `readGate`, `readPackageStatus`, `readListingPlan` | Collections, the test gate, a package, a listing |

The same functions read an artist's own (Independent Stream) contract: pass its address as
`token`.

### 4. Files

`fetchFile` and `fetchWorkFile` return a file only after its bytes were verified. Nothing
unverified is ever returned.

1. The file's manifest is read from the content store and proven against the file ID: the
   chunk hashes, length, encoding, MIME type and SHA-256 must hash to the ID (`readManifest`).
   An RPC cannot make up a manifest that passes.
2. From the chain, every chunk must match its keccak256 and the decoded file its SHA-256.
3. From Arweave or IPFS, the bytes a gateway answers must have the manifest's SHA-256. A
   gateway that answers anything else is skipped, so gateways need no trust.

`fetchRecord` does the same for a work's descriptive record and parses it. Text in a record or
a collection name is whatever its author wrote: treat it as untrusted when you display it.

### 5. Actions

Plain functions that take `{ public, wallet }` (two viem clients; they may be the same object)
and an instance. Each simulates its call first, so a call that would revert is never sent, then
sends it and waits for the receipt. Steps that are done already send nothing and say so.

| Flow | Functions |
| --- | --- |
| Store files | `prepareFile`, `storeFile` |
| Curated work through the open gate | `createCollectionThroughGate`, `buildItem`, `packageTree`, `registerPackageThroughGate`, `acceptPackage`, `signMove`, `startCuratedSale`, `openRecord`, `openCuratedEditionSale` |
| Independent Stream | `deployIndependentContract`, `deployIndependentEditions`, `listIndependentContract`, `approveIndependentItem`, `signIndependentConsent`, `startIndependentSale`, `openIndependentEditionSale`, `openRecord` |
| The 1/1 sale | `placeBid`, `settleSale`, `claimAuctionCredit`, `claimDelivery`, `restartSale`, `settleOrRefund`, `withdrawBid`, `sendRescuedToMuseum` |
| The edition sale | `bidEdition`, `raiseEditionBid`, `settleEditionSale`, `claimEditionBid`, `claimEditionBidFor`, `claimEditionCredit`, `abandonEditionSale` |
| The vault | `releaseFromVault`, `releaseFromVaultTo` |
| A work's record | `readWorkState`, `setRecord`, `finalizeRecord`, `addLocator`, `attestFileComplete` |
| Changes that need every party | `signRelicenseConsent`, `signRoyaltyRateConsent` (the network then makes the call), `signRenounce`, `renouncePowers` |
| Accounts | `stageIdentityChange`, `executeIdentityChange`, `cancelIdentityChange`, `readPendingChange` |

Works by several parties are built with `buildItem`'s `collaborators` and `payees`; every party
accepts the package with `acceptPackage`, and each takes its share from the vault itself.

A curated work, start to finish:

```ts
const clients = { public: publicClient, wallet: walletClient };

const media = prepareFile(imageBytes, "image/png");
const record = prepareFile(new TextEncoder().encode(JSON.stringify({ name: "Meridian" })), "application/json");
await storeFile(clients, sepoliaR9, media);
await storeFile(clients, sepoliaR9, record);

const { artistId } = await readArtistId(publicClient, sepoliaR9, artist);
const { item, media: mediaList } = buildItem(sepoliaR9.protocol, {
  artist,
  artistId,
  collectionId,
  primary: { fileId: media.fileId, sha256: media.sha256 },
  recordFileId: record.fileId,
  license: cc0License(await readCc0TextFileId(publicClient, sepoliaR9)),
});

const hash = itemHash(sepoliaR9.protocol, item);
const tree = packageTree([hash]);
await registerPackageThroughGate(clients, sepoliaR9, tree.root);
await acceptPackage(clients, sepoliaR9, { packageRoot: tree.root, profile: testProfile(artist) });
const { tokenId } = await startCuratedSale(clients, sepoliaR9, {
  packageRoot: tree.root,
  item,
  proof: tree.proofOf(hash),
  media: mediaList,
});
```

Two things the actions are careful about:

- **"Already minted" compares the item hash.** A token contract mints a content hash once.
  Finding the same image minted does not mean it is this work: another artist or collection
  makes another item. `readMintedToken` adopts a token only when its item hash is this item's,
  and otherwise stops with `CONTENT_ALREADY_MINTED`.
- **An artist ID is read, never assumed.** A new account's ID is its wallet's address as a
  number, but an account keeps its ID when its root is replaced, and a wallet can act for an
  account through consolidation without being its root. `readArtistId` looks an address up as
  a root; where a wallet may be consolidated, the account's ID is taken from where the chain
  records it (the package's acceptance, the token's `artistId()`) and checked with
  `readIsWallet`. Deploying an artist's own contract from a consolidated wallet needs the
  account's `artistId` passed in: see `deployIndependentContract`.

The full list, one row per function with the contract function behind it, is generated from
the source into [`docs/reference.md`](docs/reference.md).

### 6. The network

`readNetwork` is a read-only view of how an instance is governed right now: the network
account, the modules in force and any waiting to replace them, each role and who holds it, the
role every governed function needs and its wait, the settings, and the calls scheduled in the
access manager with the time each can run. What to look at comes from the instance's genesis
table (`instance.governance`, generated); each value is then read from the chain and flagged
if it differs. `npm run example:network` prints it for r9.

### Examples

| Command | What it does |
| --- | --- |
| `npm run example:read-work` | Reads a work and prints its facts. Read-only |
| `npm run example:work-page` | Prints all of `readWorkPage` as JSON. Read-only |
| `npm run example:network` | Prints how r9 is governed. Read-only |
| `npm run example:wallet -- status` | A small command-line wallet for Sepolia: `create`, `placeBid`, `settle`, `claim`. It signs with a throwaway test key from `STREAM_TEST_KEY`, sends nothing without `--send`, and refuses any chain but Sepolia |

## How it is tested

| Command | What it checks | Needs |
| --- | --- | --- |
| `npm test` | Every hash, signature and encoding against the Solidity vectors; file verification; the guards | nothing |
| `npm run test:live` | Each digest against the view functions of the deployed r9 contracts; a real work verifies | a Sepolia RPC |
| `npm run test:fork` | Every action above, end to end, on a local fork of r9 with throwaway keys. The network's own calls (pause, royalty change, relicense, rescue) are made by impersonating the role holders the instance's governance table names, scheduled and executed after their wait where the role has one | `anvil` and a Sepolia RPC |

CI runs the typecheck, the lint, `npm test` and the build. The other two need a network and
are run by hand.

## What is not here yet

- No npm package: use the repository.
- The wallet example is a command-line script, not an app.
- Test networks only, and only the r9 instance so far. Another instance is one run of the
  generator and one run of the vectors command.
- The curated flow goes through the test gate. On an instance without one, a curation signer
  signs the approval (`packageApprovalTypedData` is here; the signer's tooling is not).
- No actions for calls only the network or a role holder can make (the relicense and royalty
  calls themselves, pausing, statements, replacing an account's root). The consents and
  messages those calls need are here and tested, and `readNetwork` shows who may make them.
- Files registered with a digest other than SHA-256 are not verified, so they are refused.
- No indexer. Event reads scan from the instance's start block in windows, which suits a
  testnet's volumes.

## Reporting a problem

Ordinary bugs: open an issue. Anything that could be exploited: do not open a public issue; see
[SECURITY.md](SECURITY.md).

## License

[Apache License 2.0](LICENSE). See [NOTICE](NOTICE).
