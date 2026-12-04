# 6529 Stream SDK

The reference TypeScript library for 6529 Stream: how to read a work, show it, verify it and use
the contracts. It is built on [viem](https://viem.sh) and has no React, no Next.js and no
website code in it.

> **Status: first release, pre-audit, test network only.** The contracts this library targets
> are pre-audit and run on the Sepolia test network. The library has not been audited either.
> Nothing here claims an audit, production readiness or correctness. It refuses to run against
> a chain that is not a test network. It is not published to npm yet; the package is ready to
> be (see [`docs/publishing.md`](docs/publishing.md)).

## What this is for

The 6529 Stream contracts live in
[6529-Collections/6529-stream](https://github.com/6529-Collections/6529-stream). A contract is only
as useful as how easily others can show and use its works correctly, so the code that does that
is published here, on its own. The 6529.io pages are one consumer of this library, the same as a
marketplace, a wallet or your own site would be.

It is also here to be reviewed. A wrong hash or a wrong signature in a frontend can hurt a user
as surely as a fault in a contract. Every read, action, hash and signed message names the
contract function it rests on, with a link to the source;
[`docs/reference.md`](docs/reference.md) lists them all.

## Show a work in five minutes

Install the library and viem (Node 22 or later):

```sh
npm install @6529-collections/stream-sdk viem
```

It is prebuilt ES modules with type declarations, and has no install script. viem is a peer
dependency (`^2.21.0`); the types are checked against viem 2.52 and the latest. To use the
code of this repository before a release, install it from GitHub instead
(`npm install github:6529-Collections/6529-stream-sdk viem`; that install builds it).

Save this as `work.mjs` and run `node work.mjs`:

```js
import { createPublicClient, http } from "viem";
import { sepolia } from "viem/chains";
import { readWorkPage, sepoliaR10 } from "@6529-collections/stream-sdk";

// Name an RPC you trust (see "What verified means") that keeps the chain's old logs (see
// "The RPC provider you need"), and let viem batch the reads.
const client = createPublicClient({
  chain: sepolia,
  transport: http("https://sepolia.gateway.tenderly.co"),
  batch: { multicall: true },
});

const page = await readWorkPage(client, sepoliaR10, { tokenId: 2n }); // the sample work: examples/sample.ts

console.log(page.record.parsed?.name, "by artist", page.work.artistId);
console.log("first sale:", page.work.firstSale, "| checks:", page.checks);
const art = page.files[0];
console.log(art.mimeType, art.check.status, art.bytes ? `${art.bytes.length} bytes, show as ${art.display.kind}` : "no bytes: do not show it as verified");
```

Token 2 is "Tidal Lines", an edition master whose art is an SVG stored on chain. It verifies
in full: every check in `checks` is true, and the art's 10,229 bytes are fetched from the chain
and match the hash the token stores. Its 1/1 sold for 0.05 ETH and its edition sale is over, so
the page also shows a settled sale, an edition (1 copy minted, a sealed maximum of 1, a cap of
5) and a seller vault the artist has drawn from. A file that cannot be fetched (token 1's, which
was registered and never stored) is reported as `unavailable`, with `checks.filesVerified`
false: the last line of the example prints that case too.

`readWorkPage` returns the work's facts, the item it was minted from, its files with their
bytes, its record, licence, royalty, vaults, sale and edition sale, with what was checked
(`checks`) and the contract and function behind each part (`sources`).

Or clone the repository and run the examples:

```sh
git clone https://github.com/6529-Collections/6529-stream-sdk
cd 6529-stream-sdk
npm install
npm run example:read-work      # a work, printed as text
npm run example:work-page      # all of readWorkPage, as JSON
npm run example:network        # how the instance is governed
npm run example:wallet -- status
```

`SEPOLIA_RPC_URL` chooses the RPC for every example.

Building pages on it? [`docs/using-from-a-site.md`](docs/using-from-a-site.md) has the shape of
`readWorkPage`, the rules for showing files, and what to show a signer.

## The RPC provider you need

Most reads of a work look up events: the transaction that minted it, the item it was minted
from, the edition's original cap, the bids and the settlement, the payees of a vault. The
library scans those events from the instance's start block (`instance.startBlock`) to the
latest block, so **the RPC provider must serve logs back to that block**.

Not every provider does. Some prune old history (EIP-4444) and answer a request for older
logs with error 4444, "pruned history unavailable". A public endpoint can be a mix of nodes,
so that the same request works one time and fails the next.

- The library asks again a few times, which is enough when only some of the provider's nodes
  have pruned. If the provider still refuses, the read throws a `HistoryUnavailableError`
  (`code: "HISTORY_UNAVAILABLE"`, with the block range refused), not a bare RPC error.
- Use a provider that keeps full log history: an archive node, or a full node that has not
  pruned logs. With viem's `fallback` transport you can name a second one.
- Reads of current state use no logs and work on any provider: `readWork`, `readSale`,
  `readEditionSale`, `readSplit`, `readWorkFiles`, the account reads and the file fetches.
- These scan events and need the history: `readWorkPage`, `readWorkItem`, `readWorkMint`,
  `readSaleHistory`, `readEditionBids`, `readEdition` (for the original cap), `readWorks`,
  `readStatements`, `readVault`, `readRoyaltyVault` and `readNetwork` (for scheduled calls).

Two options of every read that scans events help here (`LogScanOptions`):

- `logClient`: a second viem client for the log requests only. The read's own client serves
  the current state; the log client is an RPC that keeps the history.
- `logSource`: something that answers the event queries in place of a fresh scan.
  `createLogCache()` is one: it keeps each query's logs in memory and next time scans only
  the blocks since (and the last few again, in case one was replaced). Pass the same cache to
  every read of a page. A source of your own (an indexer, logs the page holds) gets each
  query and a `scan` function for the part it lacks.

```ts
const logSource = createLogCache();
const page = await readWorkPage(client, sepoliaR10, { tokenId: 2n }, { logSource, logClient });
```

The examples and the live tests use the list in `examples/rpc.ts`, or the URL (or URLs,
separated by commas) in `SEPOLIA_RPC_URL`.

## What verified means

The library checks data against the hashes the contracts store. It does not check your RPC.

- **Proven locally, whatever the source:** a file's bytes match its file ID (every chunk's
  keccak256, the length, the encoding, the MIME type and the SHA-256 all hash to the ID); an
  item hashes to an item hash; a media list hashes to the item's media hash; a payee list
  derives a vault address. A gateway (Arweave, IPFS) therefore needs no trust: a wrong answer
  is detected and skipped.
- **Taken from your RPC:** which file IDs, item hash, owner, sale state and locators belong to
  a token. An RPC that lies about those can present a different, self-consistent work, and
  every check above still passes. Nothing short of a light client removes that.

So "verified" in this library means: consistent with what the chain holds, as your RPC reports
it. Use an RPC you trust, or read through two and compare.

**Verified is not safe to display.** The content store accepts any file type, including SVG,
HTML and JavaScript, and those can run code. `displayAdvice(mimeType)` (and `display` on every
file of `readWorkPage`) says how to show a file without giving it power over your page:

| Kind | Show it |
| --- | --- |
| `image` | In `<img>`, from a blob or data URL |
| `svg` | Only in `<img>`. Never inline it, never set it as `innerHTML`, never open it as a document from your own origin |
| `document` (HTML, scripts) | Only in an `<iframe sandbox="allow-scripts">`, without `allow-same-origin`, from a blob or `srcdoc` |
| `media` | In `<audio>` or `<video>` |
| `text` | As text, never as HTML |
| `download` | Offer it as a download |

Text from a record, a collection name, a statement URI or token metadata is whatever its author
wrote: escape it. The default gateways (`arweave.net`, `ipfs.io`, `dweb.link`) are public
services that see the address of whoever fetches; pass your own in `gateways` if that matters.

## The parts

### 1. Addresses, ABIs and protocol strings

[`src/generated/`](src/generated) is written by [`scripts/generate.mjs`](scripts/generate.mjs)
and never typed by hand.

- **Addresses, chain ID, start block, the network account** come from an instance's deployment
  record and genesis file in the contracts repository. The current instance is Sepolia r10
  ([`deployments/11155111/core-1795840548.json`](https://github.com/6529-Collections/6529-stream/blob/c6d4965861907841519cf3878c9db7052424a9a0/deployments/11155111/core-1795840548.json)),
  exported as `sepoliaR10`.
- **ABIs** are the ones of the commit the instance was deployed from (the record's
  `sourceCommit`), each checked against the SHA-256 in that commit's `abi/manifest.json`. The
  two merged edition-auction ABIs are checked entry by entry against the two manifest files
  they are merged from.
- **The protocol's own strings** (`instance.protocol`): each signing contract's EIP-712 domain
  name and version, the labels that start each hash, the module slots. They are read out of
  the Solidity source at `sourceCommit`, found by identifier, so they belong to an instance
  and the library hard-codes none of them. If a later instance is built from source that
  spells them differently, generating it picks that up, and the tests compare each domain with
  what the deployed contract reports about itself.
- **Every deployed contract and its source** (`instance.contracts`, `contractAt(instance, address)`): the address, the Solidity contract and its source file at `sourceCommit`, with a URL. A page can link every fact and action to the code without keeping its own list.
- **The governance table** (`instance.governance`): roles, their holders at genesis, the role
  and wait of every governed function, the settings.
- **The chain guard.** Every read and every action checks that the client is on the instance's
  chain (`assertInstanceChain`) before it sends anything or returns a result. A client with an
  account is asked every time, because a browser wallet can switch network between two steps,
  and the chain is named again when a transaction is sent, so viem refuses a send on another
  chain. An instance that is not on a test network is refused outright, by the library and by
  the generator. (A client without an account is asked once. If you build such a client on a
  wallet's provider, give it an account or make a new client when the wallet switches.)

r10 has a test-only **open gate** (`sepoliaR10.openGate`, the `SepoliaOpenGate` contract). With
the gate open nothing is curated: every package anyone submits is approved. It exists so that
anyone can try the curated flow on Sepolia. It is not part of the protocol, and the functions
that use it say so in their names (`createCollectionThroughGate`, `registerPackageThroughGate`).

To generate again, from a checkout of the contracts repository (only its git history is read):

```sh
node scripts/instances.mjs --contracts ../6529-stream          # every instance in scripts/instances.mjs
node scripts/instances.mjs --contracts ../6529-stream --check  # compare, write nothing
```

A new instance is one entry in [`scripts/instances.mjs`](scripts/instances.mjs): its name,
record, flows file and commit. Its constant, the list `instances` (by name) and
`latestInstance` are generated too. For another deployment of the same code (a local chain, a
fresh test deployment from the same commit) no generation is needed:
`instanceFromRecord(sepoliaR10, record, { name, network })` takes every address from the
deployment record.

`defineInstance(sepoliaR10, { name, chainId, startBlock, network, addresses, protocol })` is
for a deployment of other code that you still want to read: an older test instance, say. You
give its addresses and the names its contracts were compiled with (`protocol`, only the parts
that differ). The ABIs stay this release's, so calls that deployment does not have will fail;
the hashes and signing domains follow the names you give. Check one hash against that
deployment's own view before relying on them.

Each contract's ABI is its own module (`@6529-collections/stream-sdk/abis/Stream6529`), and
the package is marked free of side effects, so a bundler keeps only what a page uses. 

CI regenerates everything from the contracts repository on every pull request and fails if
`src/generated/` differs. Every ABI, the test gate's included, is checked against the SHA-256
the contracts repository's own manifest gives for it.

### 2. Hashing and signing

One implementation of every hash and every signed message the contracts check. The functions
whose result depends on the protocol's strings take them as their first argument
(`itemHash(instance.protocol, item)`), and signatures take their domain from
`signingDomains(instance)`.

| Function | What it is | Contract |
| --- | --- | --- |
| `itemHash`, `mediaHash`, `licenseKey` | An item's identity, the hash of its media list, a license's key | `StreamHashing` |
| `itemLeaf`, `packageTree`, `isPackageItem` | The package root every party signs, and each item's proof | `StreamHashing.leaf`, `isItem` |
| `manifestId`, `prepareFile` | A file's ID in the content store, from its chunks | `ContentStore.manifestId` |
| `saleId`, `statementSubjectKey` | Sale IDs and statement subjects | `EnglishAuction.saleIdOf`, `StatementLog.subjectKey` |
| `listingSubject`, `independentConsent` | What an Independent Stream consent covers | `IndependentStreamRegistry.listingSubject`, `Core.independentConsent` |
| `workStateHash` | The state a change to a work is signed for | `WorkRules.workStateHash` |
| `royaltyPayees` | The payee list of a work's royalty vault | `Splits.royaltyPayees` |
| `packageAcceptanceTypedData`, `moveToStreamTypedData` | A party accepts a package; the artist moves an item to Stream | `PackageRegistry` |
| `packageApprovalTypedData` | A curation signer approves a package | `Eip712CurationVerifier` |
| `artistRegistrationTypedData`, `consentTypedData`, `identityChangeTypedData`, `replacementAcceptanceTypedData` | Account messages | `Accounts` |
| `relicenseTypedData`, `royaltyRateChangeTypedData`, `renouncePowersTypedData` | Changes to a work | `WorkRules` |
| `releaseAuthorizationTypedData` | A payee lets someone relay a vault release | `SplitLedger` |
| `statementAuthorizationTypedData` | A signed statement | `StatementLog` |
| `encodeStreamMintRequest`, `encodeIndependentMint`, `encodeCuratedEditionOpen`, `encodeIndependentEditionOpen`, `encodeIndependent721Config`, `encodeIndependentEditionsConfig` | The byte encodings the contracts take as opaque `bytes` | see each function |

Each `...TypedData` function returns typed data for viem's `signTypedData` or `hashTypedData`.

**The package tree has one layout here:** OpenZeppelin's `StandardMerkleTree`, the one the
contracts' hashing library names. The leaves `keccak256(itemHash)` are sorted ascending and
each parent is the sorted-pair hash of its two children, so the order of the items does not
change the root. The contract accepts any sorted-pair tree, which means two tools can compute
different valid roots for the same items; a tool that wants the root this library computes
uses this layout. The tests check it against `@openzeppelin/merkle-tree`.

**How they are proven.** [`vectors/SdkVectors.t.sol`](vectors/SdkVectors.t.sol) is a Foundry
test that runs inside the contracts repository on the fully deployed test stack. It prints
every hash, digest and encoding the Solidity code produces. A signed message becomes a vector
only after the real contract accepted the signature, or its digest came from the contract's
own view function. The result is
[`test/vectors/sepolia-r10.json`](test/vectors/sepolia-r10.json), which records the commit it
came from. [`test/solidity-vectors.test.ts`](test/solidity-vectors.test.ts) checks the
TypeScript against every value: digests must be equal, and signatures made with the vectors'
test keys must be equal byte for byte. Producing the file again is one command
(`npm run vectors`); see [`vectors/README.md`](vectors/README.md). CI does not run Foundry, so
it trusts the committed file; the live suite below, which runs daily, compares the same
digests with the deployed contracts.

Two rules the library keeps, and asks of its users:

- **Do not sign a hash an RPC supplied.** Every hash that goes into a signature is computed
  locally from values the signer can see.
- **Deadlines come from the chain's clock** (`chainDeadline`), never from the computer's. The
  block time itself comes from the RPC, so it is refused when it is more than a day from the
  computer's clock: a wrong answer cannot stretch a signature's life.
- **A vault's address in a signature is computed here** (`vaultAddress`): it follows from the
  payee list alone, and the ledger's answer must agree.

### 3. Reads

| Function | What it answers |
| --- | --- |
| `readWorkPage` | What a page about one work shows, in one call: the rows below for that work, its files and record fetched and verified, what was checked, and the source of each part. It does not include other works by the artist, statements, or artist names (the chain holds profile IDs, not names) |
| `readWork` | A work's permanent facts: item hash, artist, collection, kind, seed, owner, royalty, license, record, files, and how its first sale ended |
| `readWorkItem` | The full item it was minted from (parties, payees and shares, license, sale and edition terms), checked against the item hash the token stores |
| `readWorkMint` | The mint's facts: content hash, package root, seller vault, the start transaction |
| `readWorkFiles` | Each file's hash, size, type, whether it is on chain, and its Arweave and IPFS copies |
| `readWorks` | The works of a contract, a collection or an artist |
| `readTokenMetadata`, `readContractMetadata` | What marketplaces and wallets see: `tokenURI` and `contractURI`, parsed. Compare it with what you show |
| `parseRecord` | The known keys of a descriptive record, typed |
| `readEdition` | The edition of a master: copies minted, the sealed maximum (a ceiling, not a count), the creator's original cap (from the creation event), a holder's balance |
| `readSplit`, `readVault`, `readRoyaltyVault`, `readRoyalty` | The seller vault and what each payee can release; any vault by address; the royalty vault; a royalty for a price |
| `readEscrow`, `readNetworkVaults` | What the revenue escrow holds for an account; the network's fee vault and museum vault |
| `readSale`, `readSaleHistory` | The 1/1 auction: state, top bid, end time, minimum bid; its bids and settlement |
| `readEditionSale`, `readEditionBid`, `readEditionBids` | The edition auction: status, ladder, units per step, end times, result; bids and outcomes |
| `readWorkState` | A work's changeable state, its state hash, renounced powers, a pending finalize notice |
| `readStatements` | The statements made about a token or a package |
| `readArtistId`, `readAccountOf`, `readAccount`, `readIsWallet`, `readPendingChange`, `readIsConsolidated`, `readClaimable` | Accounts, consolidated wallets, and the ETH an account can withdraw |
| `readCollections`, `readGate`, `readPackageStatus`, `previewCuratedItem`, `readListingPlan`, `readMintedToken` | What a creation flow checks before it signs or sends |
| `readNetwork` | How the instance is governed (section 6) |

The same functions read an artist's own (Independent Stream) contract: pass its address as
`token`.

**Sale proceeds and royalties wait in two different vaults.** The price of the first sale goes
to the work's seller vault, where each payee takes its share (`releaseFromVault`). Royalties
from later sales go to a second vault, the royalty vault, which splits them between the network
and the seller vault. `readRoyaltyVault` shows it, `collectRoyalties` moves the seller vault's
part on (anyone may), and the payees then take their shares as before.

### 4. Files

`fetchFile` and `fetchWorkFile` return a file only after its bytes were checked against its
file ID.

1. The file's manifest is read from the content store and proven against the file ID: the
   chunk hashes, length, encoding, MIME type and SHA-256 must hash to the ID (`readManifest`).
2. From the chain, every chunk must match its keccak256 and the decoded file its SHA-256.
3. From Arweave or IPFS, the bytes a gateway answers must have the manifest's SHA-256. A
   gateway that answers anything else is skipped.

`fetchRecord` does the same for a work's descriptive record and parses it. At most 8 RPC calls
run at once for one file, so a large file does not flood a public RPC.

### 5. Actions

Plain functions that take `{ public, wallet }` (two viem clients; they may be the same object)
and an instance. Each simulates its call first, so a call that would revert is never sent, then
sends it and waits for the receipt. Steps that are done already send nothing and say so.

| Flow | Functions |
| --- | --- |
| Store files | `prepareFile`, `storeFile`, `attestFileComplete` |
| Curated work through the test gate | `createCollectionThroughGate`, `buildItem`, `packageTree`, `registerPackageThroughGate`, `previewCuratedItem`, `acceptPackage`, `signMove`, `startCuratedSale`, `openRecord`, `openCuratedEditionSale` |
| Independent Stream | `deployIndependentContract`, `deployIndependentEditions`, `listIndependentContract`, `approveIndependentItem`, `signIndependentConsent`, `startIndependentSale`, `openIndependentEditionSale`, `openRecord` |
| The 1/1 sale | `placeBid`, `settleSale`, `claimAuctionCredit`, `claimDelivery`, `restartSale`, `settleOrRefund`, `withdrawBid`, `sendRescuedToMuseum` |
| The edition sale | `bidEdition`, `raiseEditionBid`, `settleEditionSale`, `claimEditionBid`, `claimEditionBidFor`, `claimEditionCredit`, `abandonEditionSale` |
| The vaults | `releaseFromVault`, `releaseFromVaultTo`, `collectRoyalties`, `claimMany` (batch, through the claim router), `signReleaseAuthorization` and `releaseSigned` (a payee lets someone else send its share), `flushEscrow`, `expireEscrow`, `forwardVault` |
| A work's record | `setRecord`, `finalizeRecord`, `addLocator` |
| Changes that need every party | `signRelicenseConsent`, `signRoyaltyRateConsent` (the network then makes the call), `signRenounce`, `renouncePowers` |
| Accounts | `stageIdentityChange`, `executeIdentityChange`, `cancelIdentityChange` (also contests a replacement), `signReplacementAcceptance` (the new root accepts a replacement by the network) |

A complete, runnable curated flow (store the files, register, accept, start, publish the
record) is in [`examples/wallet.ts`](examples/wallet.ts), in the `create` command. Works by
several parties are built with `buildItem`'s `collaborators` and `payees`; every party accepts
the package with `acceptPackage`, and each takes its share from the vault itself.

What the actions are careful about:

- **An item is checked before anyone signs for it.** An item that breaks a rule of the
  registry (payees out of order, a zero share, a payee who is not a party) is approved and
  accepted all the same and only refused when its sale starts, without a reason, after every
  party has signed. `itemProblems` names the broken rule, `previewCuratedItem` also asks the
  registry, and `buildItem`, `acceptPackage` (given the items) and `signMove` run them first.
- **"Already minted" compares the item hash.** A token contract mints a content hash once.
  Finding the same image minted does not mean it is this work: another artist or collection
  makes another item. `readMintedToken` adopts a token only when its item hash is this item's,
  and otherwise stops with `CONTENT_ALREADY_MINTED`.
- **An artist ID is read, never assumed.** A new account's ID is its wallet's address as a
  number, but an account keeps its ID when its root is replaced, and a wallet can act for an
  account through consolidation without being its root. `readAccountOf` is the one function
  that answers "whose wallet is this"; the contracts can only say it for a root today, so for
  a consolidated wallet it checks the accounts the caller names. Deploying an artist's own
  contract from a consolidated wallet needs the account's `artistId` passed in.
- **A listing is signed for the share that was shown.** `listIndependentContract` takes the
  network's share the artist agreed to and signs nothing if the chain now says another.
- **"Take out" is offered to the right wallet.** A payee named by artist ID is paid at its
  account's payout address, and only that address can send the release; the artist's other
  wallets cannot. `readSplit` says for each payee where the money goes and who can send
  (`paidTo`, `canRelease`), `releaseFromVault` refuses another caller with the reason,
  and from another wallet the payout address signs (`signReleaseAuthorization`) and anyone
  sends (`releaseSigned`).
- **ETH is sent only to the instance's own contracts.** The edition actions refuse an auction
  address that is not one of the instance's two.

**Your own sender and signer.** An action sends and signs through the wallet client. A site
that has its own way of doing both (a step runner, a transaction status line, signatures kept
across a reload) adds two functions to the clients, and every action uses them:

```ts
const clients: StreamClients = {
  public: publicClient,
  wallet: walletClient,
  // Each transaction, complete: to, data, value, and the call it encodes. Answer its hash.
  sendTransaction: (request) => mySender.send(request),
  // Each EIP-712 message. Answer a signature: a new one, or one kept for this very message.
  signTypedData: (request) => mySigner.sign(request.typedData),
};
```

The action still does the rest: the chain check, the reads, the simulation before each send
(a call that would revert never reaches your sender) and the wait for the receipt. Check a
kept signature with `isSignedBy` before answering with it. `txRequest` builds the same
request shape for a call of your own.

Errors thrown by the library are `StreamSdkError`s with a stable `code` (`StreamErrorCode`).
A revert of a contract comes through as viem's error, with the contract's own error name.
`describeError(error)` gives one answer for anything thrown: the library's `code`, the
contract's error name (`contractError`, also set on a library error that stands for a
contract's refusal) and whether the wallet's user refused. `isStreamSdkError(error, code)`
recognises a library error without `instanceof`, for a site that may load two copies.

**Signatures.** A plain wallet's signature is accepted in two forms only: 65 bytes with `v`
27 or 28 and a low `s`, or the 64-byte ERC-2098 compact form. `ecdsaSignatureProblem` says
why a signature would be refused, and `isSignedBy` checks a stored signature against the
wallet expected, before it is used. A contract wallet's signature can only be checked on
chain.

**Content that was minted before.** A token contract mints a content hash once. After a burn
the content mints again only when the network has released it, for the artist the release
names, and never from the burned item. `readContentState` reads that rule; `readMintedToken`
only says whether this item is minted now.

### 6. The network

`readNetwork` is a read-only view of how an instance is governed right now: the network
account, the modules in force and any waiting to replace them, each role and who holds it, the
role every governed function needs and its wait, the settings, and the calls scheduled in the
access manager with the time each can run. What to look at comes from the instance's genesis
table (`instance.governance`, generated); each value is then read from the chain and flagged
if it differs. The access manager cannot list a role's members, so the holders shown are the
ones known at genesis, any you name (`extraAccounts`), and every account a `RoleGranted`
event names (`readRoleGrants`), each asked of the chain with `hasRole`.

## How it is tested

| Command | What it checks | Needs |
| --- | --- | --- |
| `npm test` | Every hash, signature and encoding against the Solidity vectors; file verification; the guards; the item rules | nothing |
| `npm run test:live` | Each digest against the view functions of the deployed r10 contracts; a real work, its page, vaults, metadata and the governance | a Sepolia RPC |
| `npm run test:fork` | Every action, end to end, on a local fork of r10 with throwaway keys, and the wallet example run as a user would. The network's own calls (pause, royalty change, relicense, rescue) are made by impersonating the role holders the governance table names, scheduled and executed after their wait where the role has one | `anvil` and a Sepolia RPC |

CI runs, on every pull request: typecheck, lint, `npm test`, the reference-table check, the
build, a pack-and-install test from an empty project, the unit tests on the oldest viem the
package allows, and a regeneration of `src/generated/` from the contracts repository. The live
suite runs daily in its own workflow. The fork suite is run by hand.

## What is not here yet

- No npm package: install from GitHub.
- The wallet example is a command-line script, not an app.
- Test networks only, and one instance at a time: Sepolia r10. The library carries one set of
  ABIs and one set of protocol strings per instance, and r10 renamed the signing domains and
  hash labels, so the earlier r9 instance is not in this release (it is in the git history,
  at the commit before r10 was added).
- The curated flow goes through the test gate. On an instance without one, a curation signer
  signs the approval (`packageApprovalTypedData` is here; the signer's tooling is not).
- No actions for calls only the network or a role holder can make (the relicense and royalty
  calls themselves, pausing, statements, replacing an account's root, a file's preferred
  locator). The consents and messages those calls need are here and tested, and `readNetwork`
  shows who may make them.
- Only ETH: releases of other assets from a vault are possible (`asset`) but not exercised.
- Files registered with a digest other than SHA-256 are not checked, so they are refused.
- No indexer. Event reads scan from the instance's start block in windows on every call, which
  suits a testnet's volumes.
- The source links in the doc comments point at one commit of the contracts repository. They
  are updated when the library moves to a new instance.

## Reporting a problem

Ordinary bugs: open an issue. Anything that could be exploited: do not open a public issue; see
[SECURITY.md](SECURITY.md).

## License

[Apache License 2.0](LICENSE). See [NOTICE](NOTICE). Changes are listed in
[CHANGELOG.md](CHANGELOG.md).
