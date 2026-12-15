# Using the SDK from a site

A site builds its work page on a viem client and on `readWorkPage`, the read that returns what
a page about one work shows. It builds its create flow and its bidding flow on the actions,
which [`reference.md`](reference.md) describes along with every other function.

Version 0.4.0 adds the Sepolia r13 instance, `sepoliaR13`, which the examples here read.
`npm ls @6529-collections/stream-sdk` prints the version you installed. If it prints an older one,
update with `npm install @6529-collections/stream-sdk@latest`. A new version is on `main` for a
short time before it is on npm. Until then,
`npm install github:6529-Collections/6529-stream-sdk viem` installs `main`.

## Clients

The reads of the chain take a viem client and an instance (`sepoliaR13`). The actions take two
clients and an instance.

A read takes any client. Use one with an explicit RPC and `batch: { multicall: true }`, so that
viem batches the reads of one page.

An action takes `{ public, wallet }`, and `wallet` must have an account. The library checks the
wallet's chain before every signature and transaction and refuses a wrong one with
`WrongChainError`. It never asks the wallet to switch: switching is the site's job.

To route every transaction and signature of an action through your own code, give the clients
`sendTransaction` and `signTypedData`, as
[Your own sender and signer](../README.md#your-own-sender-and-signer) in the README shows. You
get the calldata and the typed data, and the action keeps its checks. It asks the wallet for its
chain again immediately before each hand-over.

A transaction an action sent comes back as `Sent`: `hash` is the transaction that was mined, and
`submittedHash` is the one the wallet answered. Follow a pending transaction by
`submittedHash`, and link the mined one by `hash`. To learn a hash before the receipt, give the
clients `onTransactionSubmitted`.

### Errors

The library throws `StreamSdkError`, with a stable `code` (`StreamErrorCode`). A contract's own
refusal comes through as viem's error, and `isContractRevert(error, "Name")` tells which one.

`NOT_LISTED` means that the token contract is neither the instance's curated contract nor one
its Independent Stream registry ever listed. `readWorkPage`, `readWork` and `readSale` throw it.
Show "not a work of this network" for it, and nothing the contract answered.

To turn any failure into your own sentence, call `describeError(error)`. Switch on `code`, then
on `contractError`, the contract's own error name. `CONTRACT_ERROR_CODES` maps each contract
error that means the same as a library code to that code, such as `ContentAlreadyMinted` to
`CONTENT_ALREADY_MINTED`.

Two codes say that a transaction's story did not end with its receipt:

- `TRANSACTION_REPLACED` (`TransactionReplacedError`): the wallet's user cancelled the pending
  transaction or put a different call in its place. The call did not run. The error holds
  `submittedHash`, `minedHash` and `reason` (`"cancelled"` or `"replaced"`).
- `ACTION_INCOMPLETE` (`IncompleteActionError`): `storeFile`, `settleEditionSale` or
  `attestFileComplete` stopped after at least one of its transactions was mined. The error holds
  the mined hashes (`transactions`), the contract function that failed (`failedStep`) and the
  failure (`cause`), and `describeError` reads the contract's error name from `cause`. Show the
  mined transactions as done, and call the action again to go on. A release that created its
  vault first throws it too when the release then fails: `releaseFromVault`,
  `releaseFromVaultTo`, `releaseSigned` and `collectRoyalties`.

### Logs and the RPC provider

`readWorkPage` and the other reads that scan events need logs back to `instance.startBlock`. A
provider that has pruned them makes those reads throw `HistoryUnavailableError`
(`code: "HISTORY_UNAVAILABLE"`). Show "the data provider cannot serve this work's history" for
it, and never "work not found".
[The RPC provider you need](../README.md#the-rpc-provider-you-need) in the README lists the
reads that scan.

Without a cache, each of those reads scans the chain again on every call. Make one
`createLogCache()` per page session and pass it as `logSource` to every read. If your main RPC
prunes, pass an RPC that keeps the history as `logClient`. A site with its own log store can
write a `LogSource`: a function that receives each query and a `scan` function for the blocks it
lacks.

### Other deployments

For a deployment of other code that you still want to read, such as an older test instance,
call `defineInstance(sepoliaR13, { name, chainId, startBlock, network, addresses, protocol })`.
Give `protocol` the names that deployment's contracts were compiled with, only the parts that
differ. The ABIs stay this release's, so a call that deployment lacks fails. `defineInstance`
has unit tests and has not been run against a second deployment. For another deployment of the
same code, call `instanceFromRecord(sepoliaR13, record, { name, network })`.

## Sale terms and request decoders

- Before a sale exists, `readSaleTerms` gives the opening bid, the least raise and the timings a
  new sale would get.
- `decodeStreamMintRequest` decodes stored request bytes, with the move's nonce and deadline,
  and `decodeIndependentMint` decodes an Independent Stream request. `mediaMatchesItem` checks a
  media list against its item.

## The work page: `readWorkPage`

`checks` says which parts the library checked against the hashes the token contract stores, as
your RPC reports them. [What verified means](../README.md#what-verified-means) in the README
gives the limits. The library does not verify `metadata`, and it takes the owner and the sale
state from your RPC.

```ts
const page = await readWorkPage(client, sepoliaR13, { tokenId }, { fetchFiles: "primary" });
```

| Field | What it holds | Notes for display |
| --- | --- | --- |
| `blockNumber` | The block the work's facts, its record and its file list were read at | The sale, the vaults, the metadata and the edition are each read at the latest block of their own request |
| `work` | Item hash, artist ID and identity, collection, serial, kind, owner, `firstSale`, royalty, record flags, license, media list | `firstSale` is `"none"`, `"sold"`, `"unsold"`, `"rescued"` or `"unknown"`. `owner` is null for a burned token. `artist` holds addresses and profile IDs, and no name. `listing` is null for the curated contract |
| `item` | The item the work was minted from, or null if the read found none | `checks.itemMatchesToken` says whether it hashes to `work.itemHash` |
| `parties` | Who is credited, the lead artist first | From `item` |
| `files[]` | Each file: ID, role, SHA-256, size, type, `onChain`, `locators`, `check`, `bytes`, `display` | `bytes` only when `check.status === "verified"`. Show them as `display` says. The attributes from SHA-256 to `locators` are null for a file whose description was not read, and `check.cause` is then the error. See [Showing a file](#showing-a-file) |
| `record` | `fileId`, `json`, `parsed` (name, description, artists, year, medium, dimensions, attributes), `check`, `finalized` | The text is the artist's own: escape it. `parsed` is null unless the record verified |
| `metadata` | `tokenURI`, parsed: what marketplaces and wallets show | Not verified. Compare it with the page; do not build the page from it. `recordStatus` set means the renderer did not use the record |
| `license` | `spdxId`, `textFileId`, `key`, `locked`, `canChange`, `atMint` | Use `canChange` for "can this still change": it is false for CC0 and for a locked license |
| `royalty` | `receiver`, `rate` (of 100,000), `percent`, `locked` | |
| `royaltyVault` | The second vault royalties are paid to, and the seller vault's part waiting there | `collectRoyalties` moves that part on, and anyone can send it. `split.created` is false for a vault nobody has created yet, and `collectRoyalties` then creates it first. Null when the read of the vault failed |
| `royaltyVaultError` | Why `royaltyVault` is null: the error of its read. Null when the vault was read | Say that the vault was not read. `royalty.receiver` still names the address royalties are paid to |
| `split` | The seller vault, whether the ledger has created it (`created`), and per payee: `kind`, `artistId`, `account`, share, `paidTo`, `releasableBy`, `releasable`, `released`, `mark` | Show `paidTo` as the address being paid. See [Payees](#payees) |
| `sale`, `saleHistory` | The 1/1 auction now, and its bids and settlement | `sale.bid` is 0 and `bidder` null when nobody holds a bid. `minimumBid` is null when the sale takes no bids. `sale.served` is false when the auction takes no more bids for an artist's own contract: hide the bid form |
| `editionSale`, `edition` | An edition master's edition sale, and the edition (`minted`, `sealedMaximum`, `cap`) | Null for an original. Show the three numbers separately. See [Editions](#editions) |
| `checks` | What was checked | Each is `true`, `false` or `null`. See [`checks`](#checks) |
| `filesFetched` | `{ verified, total }`, the record included | |
| `sources` | For each part, the contract it was read from or the transaction it was decoded from | Link the transaction when the item came from one. See [Sources](#sources) |

For an artist's own contract, `work.listing` holds how the registry lists the contract. Its
`status` is `"active"` or `"delisted"`. Say on the page of a delisted contract that the network
delisted it.

[`CHANGELOG.md`](../CHANGELOG.md) lists what changed in this shape. Version 0.2.0 added the
`paused` and `heldFor` fields of a payee, and made `paidTo` null while a payout is paused.
Version 0.4.0 adds `blockNumber` and `royaltyVaultError`, and lets the attributes of a file be
null. It also adds `work.listing`, `sale.listing`, `sale.served`, a payee's `mark` and an
edition's `royaltyRateLocked`.

### Editions

Use `editionSale.biddingOpen` to decide whether bidding is open, and never the clock. Show three
separate numbers: copies minted, the sealed maximum (null until sealed) and the creator's
original cap. The sealed maximum is a ceiling on the copies, and `minted` is the count, so do
not write "sealed at N minted".

`edition.royaltyRateLocked` is true once the edition's royalty rate can never change again. The
lock is the edition's own. A lock on the master work's rate (`work.royalty.locked`) does not
set it.

### Sources

Each entry of `sources` has a `kind`:

- `"contract"`: a contract, its address, and the functions or events read.
- `"transaction"`: the part was decoded from a transaction's input. The entry holds the
  `transactionHash` and the contract that transaction called.

`contractAt(instance, address)` or `instance.contracts[name]` gives the Solidity source URL. The
item is the one part that can come from a transaction: link the transaction for it.

### `checks`

Every field is `true`, `false` or `null`.

- `true`: checked, and it held.
- `false`: checked, and it failed. Say that the part did not verify, and do not present it as
  fact.
- `null`: not checked, because the data was not available or was not fetched. Show no "verified"
  mark for it.

| Check | Meaning |
| --- | --- |
| `itemMatchesToken` | `item` hashes to `work.itemHash`. Null when no item was found |
| `contentMatchesPrimaryFile` | The item's content hash is the primary file's SHA-256. Null without the item, or when that file's description was not read |
| `filesMatchItem` | `files`, with their hashes, are the media list the item commits to. Null without the item, without files, or when a file's description was not read |
| `splitMatchesMint` | The seller vault derived from the item's payees is the one the mint recorded |
| `filesVerified` | Every listed file, and the record if open, was fetched and verified. False when one was `unavailable`. Null when none was `unavailable` and some were not fetched, or no file is listed and the record is not open |

With the default `fetchFiles: "primary"`, `filesVerified` is never `true` for a work of several
files.

Each check compares parts of the page as it is returned: `item` with `work`, `files` with
`item`, `split` with `mint`. The page asks the token for the work's facts once, so every part
belongs to that one answer.

### Payees

A payee is named in one of two ways, and `kind` says which:

- `"artist"`: by an artist ID. It names no address, so `account` is null. The item holds the
  zero address there, and showing a profile for that address is a bug. Show the artist by
  `artistId`, and `paidTo` as the address being paid. That is the account's payout address,
  which the artist can change. It is null while the account does not exist, or while the
  account is frozen or changing its payout. The payee then has `paused` and `heldFor`. Say that
  the share is held. The payee is still owed it.
- `"address"`: by one fixed address, in `account` and `paidTo` alike.

Show the "take out" button when `canRelease(payee, connectedWallet)` is true. For an artist
payee, that is only the wallet that equals `paidTo`. The artist's other wallets need
`signReleaseAuthorization` and `releaseSigned`. For an address payee, any connected wallet can
send the release, and the money goes to `paidTo`. To call `releaseFromVault`, pass
`split.payees.map((payee) => payee.listed)` as the payee list.

`mark` is set while a mark runs on the payee's ETH share. Anyone can set one. If the payee has
not released `mark.remaining` by `mark.dueAt`, anyone can then send that amount to the network.
Show the date beside the share. A paused payee cannot release, and its mark keeps running.

`split.created` is false while nobody has created the vault, as after a sale started with a
first bid. The amounts are still owed. The first release then sends two transactions: one
creates the vault and one pays. Tell the user before the wallet asks twice. The result carries
the first as `vaultCreated`.

### Options

- `fetchFiles`: `"primary"` (default), `"all"` or `"none"`. On a list page, pass `"none"` or use
  `readWork`. A work page needs `"primary"` or `"all"`.
- `fetchRecord`: default true.
- `holder`: include this wallet's edition balance.
- `gateways`, `maxBytes`, `timeoutMs`, `fetch`: passed to the file fetch. The default gateways
  are public services that see the IP address of whoever fetches.
- `fromBlock`, `blockWindow`, `logSource`, `logClient`: for the event scans.

## Showing a file

"Verified" means the bytes are the ones the work commits to. A verified file can still run code
in your page: the content store accepts any type, and SVG, HTML and JavaScript can run code.
Each file carries `display` (`displayAdvice(mimeType)`):

| `display.kind` | How to show it | Never |
| --- | --- | --- |
| `image` | `<img>` with a blob URL or data URL made from `bytes` | |
| `svg` | `<img>` only. In an `<img>` an SVG's scripts do not run and it cannot load other resources | Inline it, set it as `innerHTML`, use `<object>`/`<embed>`/`<iframe>` with your origin, or open it as a document from your own origin |
| `document` | `<iframe sandbox="allow-scripts">` (the value of `display.iframeSandbox`) with a blob URL or `srcdoc` | Add `allow-same-origin`, serve it from your own origin, or put it in your DOM |
| `media` | `<audio>` or `<video>` with a blob URL | |
| `text` | As text (`textContent`), in a `<pre>` if you like | As HTML |
| `download` | A download link | Render it |

- Set the blob's type from `file.mimeType`, which the manifest declares and the file ID
  commits to. The store limits it to lowercase letters, digits and `+-._/`. For a verified
  file, `mimeType`, `length` and `display` come from the manifest the bytes were checked
  against. `mimeType` is null only for a file whose description was not read. Such a file
  has no bytes, and its `display` says to offer a download.
- An image URL inside the token metadata (`metadata.json`, the parsed `tokenURI`) or inside a
  record can point anywhere. Loading it tells that server who is looking. Prefer the verified
  `files[]`.

All text from the chain is untrusted: record fields, collection names, statement URIs, token
metadata. Escape it, and consider removing control and bidirectional-override characters from
names before listing them.

## Before a wallet signs

The library computes every hash that goes into a signature locally. It takes deadlines from the
chain's clock, and refuses when that clock is more than a day from the computer's. A wallet
shows the signer the fields of a message. It cannot say what a hash among them stands for, such
as a package root, an item hash or a state hash, so the site shows that:

| Signature | Show the signer |
| --- | --- |
| `acceptPackage` | Every item of the package they are a party of: files, parties, payees and shares, license, edition terms. Pass those items in `items`: each is checked against the registry's rules first |
| `signMove` / `startCuratedSale` | The one item, and that anyone holding the signature can start its sale once until the deadline |
| `listIndependentContract` | The contract, and the network's share (`readListingPlan(...).feeShare`). Pass that number as `expectedFeeShare` |
| `signIndependentConsent` | The item and the royalty rate the artist approved |
| `signRelicenseConsent`, `signRoyaltyRateConsent`, `signRenounce` | The work's current state (`readWorkState`) and the change. Every party signs the same deadline: pass the first signer's `deadline` to the others |
| `stageIdentityChange` | All four fields of the identity after the change (`readAccount` gives the current ones) |
| `signReleaseAuthorization` | The vault, the recipient and the amount. `"all"` must be chosen explicitly, and the largest `uint256` is refused as an exact amount because the ledger reads it as everything |

## Moving an adapter written before version 0.1.0

`readWorkPage` had another shape in this repository before version 0.1.0 was published to npm on
2 December 2026. An adapter written against that earlier shape needs these changes.

Changed values and types:

- `checks.*` are `boolean | null`. They were `boolean`.
- `work.firstSale` is `"none" | "sold" | "unsold" | "rescued" | "unknown"`. The values `"unbid"`
  and `"frozenOut"` are gone.
- `sale.bid` is 0 when nobody holds a bid.
- `split.payees[].account` is null for a payee named by artist ID. It was the zero address.
- Each `sources.*` entry has a `kind`. `sources.item` is `kind: "transaction"`, with a
  `transactionHash`, when the item was decoded from the start transaction. Its `contract` is
  then the contract that transaction called.

New fields:

- At the top level: `royaltyVault`, `metadata`, `edition` and `filesFetched`.
- `checks.filesMatchItem`, `record.parsed` and `files[].display`.
- `license.canChange`. Use it in place of `locked`.
- On each of `split.payees[]`: `kind`, `listed`, `releasableBy`, and `paidTo` with
  `payoutAddress`, which hold the same value. `canRelease(payee, viewer)` is a new function.
- `edition.cap` and `edition.sealedMaximum`. A sealed edition's `maxSupply` is its final
  maximum. It is not the number of copies minted.

In other functions:

- `bid` is now `placeBid`, and `createCollection` is `createCollectionThroughGate`.
- `testProfile`, `send` and `sign` are in `@6529-collections/stream-sdk/testing`.
- `listIndependentContract` needs `expectedFeeShare`, and `signReleaseAuthorization` needs
  `amount`.
- `settleEditionSale` returns `{ settled, voided, transactions }`.
- `stageIdentityChange` takes the whole `next` identity.
- The hash functions whose result depends on the protocol's strings take `instance.protocol`
  first, as in `itemHash(instance.protocol, item)`.

## What the site must do itself

- Choose and trust an RPC. The library does not verify it.
- Switch the wallet's network.
- Supply names. The chain holds profile IDs and addresses, and names come from wherever the
  site keeps profiles.
- Index. Without a `logSource`, `readWorks` and the history reads scan events from the
  instance's start block on every call. A site with its own indexer can use these reads to
  check it.
- Register consolidations. They are made in the 6529 delegation contract
  (`instance.delegation`), outside these contracts. The library only reads them (`readIsWallet`,
  `readIsConsolidated`).
