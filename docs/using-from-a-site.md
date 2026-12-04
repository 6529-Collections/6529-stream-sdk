# Using the SDK from a site

For someone building pages on this library: a work page, a create flow, a bidding flow. The
function-by-function reference is [`reference.md`](reference.md); this page is the shape of
the main read, the rules for showing files, and what a site must do itself.

## Clients

Every function takes a viem client and an instance (`sepoliaR10`).

- **Reads** take any client. Use one with an explicit RPC and `batch: { multicall: true }`, so
  the reads of one page go out as a few requests.
- **Actions** take `{ public, wallet }`. `wallet` must have an account. The library checks
  the wallet's chain before every signature and transaction and refuses a wrong one
  (`WrongChainError`); it never asks the wallet to switch. Switching is the site's job.
- Errors the library throws are `StreamSdkError` with a stable `code` (`StreamErrorCode`). A
  contract's own refusal comes through as viem's error; `isContractRevert(error, "Name")`
  tells which.
- Before a sale exists, `readSaleTerms` gives the opening bid, the least raise and the
  timings a new sale would get. A vault payee whose account is frozen or changing its payout
  has `paidTo: null` with `paused` and `heldFor`: say the share is held, not that nobody is
  owed it.
- To route every transaction and signature of an action through your own code, give the
  clients `sendTransaction` and `signTypedData` (see "Your own sender and signer" in the
  README). You get the calldata and the typed data; the action keeps the checks.
- Stored request bytes decode with `decodeStreamMintRequest` (with the move's nonce and
  deadline) and `decodeIndependentMint`; `mediaMatchesItem` checks a media list against its
  item.
- To turn any failure into your own sentence, use `describeError(error)`: switch on `code`,
  then on `contractError` (the contract's own error name). `CONTRACT_ERROR_CODES` lists the
  contract errors that mean the same as a library code.
- **Do not rescan the chain on every read.** Make one `createLogCache()` per page session and
  pass it as `logSource` to every read; pass a history-keeping RPC as `logClient` if your main
  RPC prunes. A site with its own log store can write a `LogSource` in a few lines.
- **Another deployment** (an older test instance, a private one): `defineInstance(sepoliaR10,
  { name, chainId, startBlock, network, addresses, protocol })` instead of a copy of the
  instance table. Give `protocol` the names that deployment's contracts were compiled with.
- **The RPC provider must keep old logs.** `readWorkPage` and the other reads that scan events
  need logs back to `instance.startBlock`. A provider that has pruned them makes those reads
  throw `HistoryUnavailableError` (`code: "HISTORY_UNAVAILABLE"`): show "the data provider
  cannot serve this work's history", not "work not found". See "The RPC provider you need" in
  the README.

## The work page: `readWorkPage`

One call returns what a page about one work shows. Every part is checked against the hashes
the token contract stores, as your RPC reports them (see "What verified means" in the README).

```ts
const page = await readWorkPage(client, sepoliaR10, { tokenId }, { fetchFiles: "primary" });
```

| Field | What it holds | Notes for display |
| --- | --- | --- |
| `work` | Item hash, artist ID and identity, collection, serial, kind, owner, `firstSale`, royalty, record flags, license, media list | `firstSale` is `"none"`, `"sold"`, `"unsold"` or `"rescued"`. `owner` is null for a burned token. `artist` holds addresses and profile IDs, not a name |
| `item` | The item the work was minted from, or null if it could not be found | When present it hashes to `work.itemHash` |
| `parties` | Who is credited, the lead artist first | From `item` |
| `files[]` | Each file: ID, role, SHA-256, size, type, `onChain`, `locators`, `check`, `bytes`, `display` | `bytes` only when `check.status === "verified"`. Show them as `display` says (below) |
| `record` | `fileId`, `json`, `parsed` (name, description, artists, year, medium, dimensions, attributes), `check`, `finalized` | The text is the artist's own: escape it. `parsed` is null unless the record verified |
| `metadata` | `tokenURI`, parsed: what marketplaces and wallets show | Not verified. Use it to compare, not as the page's source. `recordStatus` set means the renderer could not use the record |
| `license` | `spdxId`, `textFileId`, `key`, `locked`, `canChange`, `atMint` | Use `canChange` for "can this still change": it is false for CC0 and for a locked license |
| `royalty` | `receiver`, `rate` (of 100,000), `percent`, `locked` | |
| `royaltyVault` | The second vault royalties are paid to, and the seller vault's part waiting there | `collectRoyalties` moves that part on; anyone may |
| `split` | The seller vault, and per payee: `kind`, `artistId`, `account`, share, `paidTo`, `releasableBy`, `releasable`, `released` | Below, "Payees" |
| `sale`, `saleHistory` | The 1/1 auction now, and its bids and settlement | `sale.bid` is 0 and `bidder` null when nobody holds a bid. `minimumBid` is null when the sale takes no bids |
| `editionSale`, `edition` | An edition master's edition sale, and the edition (`minted`, `sealedMaximum`, `cap`) | Null for an original. Use `editionSale.biddingOpen`, not the clock. Show three separate numbers: copies minted, the sealed maximum (null until sealed) and the creator's original cap. The sealed maximum is a ceiling, not a count: do not write "sealed at N minted" |
| `checks` | What was checked | Below |
| `filesFetched` | `{ verified, total }`, the record included | |
| `sources` | For each part, where it came from: `kind: "contract"` (a contract, its address, the functions or events read) or `kind: "transaction"` (decoded from a transaction's input: its `transactionHash` and the contract it called) | `contractAt(instance, address)` or `instance.contracts[name]` gives the Solidity source URL. The item is the part that can come from a transaction: link the transaction |

### `checks`

Every field is `true`, `false` or `null`.

- `true`: checked, and it held.
- `false`: checked, and it FAILED. Do not present that part as fact; say that it did not verify.
- `null`: not checked, because the data was not available or was not fetched. Do not show a
  "verified" mark for it.

| Check | Meaning |
| --- | --- |
| `itemMatchesToken` | The item found hashes to the item hash the token stores |
| `contentMatchesPrimaryFile` | The item's content hash is the primary file's SHA-256 |
| `filesMatchItem` | The files the record lists are the media list the item commits to |
| `splitMatchesMint` | The seller vault derived from the item's payees is the one the mint recorded |
| `filesVerified` | Every listed file and the record were fetched and verified. Null when some were not fetched: with the default `fetchFiles: "primary"` and a work of several files it stays null |

### Payees

A payee is named in one of two ways, and `kind` says which:

- `"artist"`: by an artist ID. It names no address: `account` is null (the item holds the zero
  address there, and showing a profile for that address is a bug). Show the artist by
  `artistId`, and `paidTo` as the address being paid: the account's payout address, which the
  artist can change, or null while the account does not exist.
- `"address"`: by one fixed address, in `account` and `paidTo` alike.

Show the "take out" button when `canRelease(payee, connectedWallet)` is true: for an artist
payee that is only the wallet that equals `paidTo` (the artist's other wallets need
`signReleaseAuthorization` and `releaseSigned`); for an address payee any connected wallet
can send it and the money goes to `paidTo`. To call `releaseFromVault`, pass
`split.payees.map((payee) => payee.listed)` as the payee list.

### Options

- `fetchFiles`: `"primary"` (default), `"all"` or `"none"`. A list page wants `"none"` or
  `readWork`; a work page wants `"primary"` or `"all"`.
- `fetchRecord`: default true.
- `holder`: include this wallet's edition balance.
- `gateways`, `maxBytes`, `timeoutMs`, `fetch`: passed to the file fetch. The default gateways
  are public services that see who fetches.
- `fromBlock`, `blockWindow`: for the event scans.

The shape only gains fields from here; a change to an existing field will be announced in
[`CHANGELOG.md`](../CHANGELOG.md).

## Showing a file

"Verified" means the bytes are the ones the work commits to. It does not mean they are safe
to put in your page: the content store accepts any type, and SVG, HTML and JavaScript can run
code. Each file carries `display` (`displayAdvice(mimeType)`):

| `display.kind` | How to show it | Never |
| --- | --- | --- |
| `image` | `<img>` with a blob URL or data URL made from `bytes` | |
| `svg` | `<img>` only. In an `<img>` an SVG's scripts do not run and it cannot load other resources | Inline it, set it as `innerHTML`, use `<object>`/`<embed>`/`<iframe>` with your origin, or open it as a document from your own origin |
| `document` | `<iframe sandbox="allow-scripts">` (the value of `display.iframeSandbox`) with a blob URL or `srcdoc` | Add `allow-same-origin`, serve it from your own origin, or put it in your DOM |
| `media` | `<audio>` or `<video>` with a blob URL | |
| `text` | As text (`textContent`), in a `<pre>` if you like | As HTML |
| `download` | A download link | Render it |

Two more rules:

- Set the blob's type from `file.mimeType`, which the manifest declares and the file ID
  commits to. The store limits it to lowercase letters, digits and `+-._/`.
- An image URL inside `metadata.json` or inside a record can point anywhere. Loading it tells
  that server who is looking. Prefer the verified `files[]`.

All text from the chain is untrusted: record fields, collection names, statement URIs, token
metadata. Escape it, and consider removing control and bidirectional-override characters from
names before listing them.

## Before a wallet signs

The library computes every hash that goes into a signature locally and takes deadlines from
the chain's clock (refusing when that clock is more than a day from the computer's). A site
should still show the signer what the opaque hash stands for:

| Signature | Show the signer |
| --- | --- |
| `acceptPackage` | Every item of the package they are a party of: files, parties, payees and shares, license, edition terms. Pass those items in `items`: each is checked against the registry's rules first |
| `signMove` / `startCuratedSale` | The one item, and that anyone holding the signature can start its sale once until the deadline |
| `listIndependentContract` | The contract, and the network's share (`readListingPlan(...).feeShare`); pass that number as `expectedFeeShare` |
| `signIndependentConsent` | The item and the royalty rate the artist approved |
| `signRelicenseConsent`, `signRoyaltyRateConsent`, `signRenounce` | The work's current state (`readWorkState`) and the change. Every party signs the same deadline: pass the first signer's `deadline` to the others |
| `stageIdentityChange` | All four fields of the identity after the change (`readAccount` gives the current ones) |
| `signReleaseAuthorization` | The vault, the recipient and the amount (`"all"` must be chosen explicitly) |

## What changed since the first version of `readWorkPage`

If your adapter was written against the first version:

- `checks.*` are `boolean | null` (they were `boolean`); `checks.filesMatchItem` and
  `filesFetched` are new.
- `work.firstSale` is `"none" | "sold" | "unsold" | "rescued"` (was `"unbid"`, `"frozenOut"`).
- `license.canChange` is new; use it instead of `locked`.
- New top-level `royaltyVault`, `metadata`, `edition`; new `record.parsed`; `files[].display`;
  `split.payees[].payoutAddress` and `releasableBy`; `edition.cap`.
- `sale.bid` is 0 when nobody holds a bid.
- `split.payees[].account` is null for a payee named by artist ID (it was the zero address);
  `kind`, `paidTo` (the same value as `payoutAddress`) and `listed` are new, and so is
  `canRelease(payee, viewer)`. `sources.*` have a `kind`, and `sources.item` is
  `kind: "transaction"` with a `transactionHash` when the item was decoded from the start
  transaction; its `contract` is now the contract that transaction called.
- `edition.sealedMaximum` is new. A sealed edition's `maxSupply` is its final maximum, not
  the number of copies minted; earlier text here said otherwise.
- Elsewhere: `bid` is `placeBid`; `createCollection` is `createCollectionThroughGate`;
  `testProfile`, `send` and `sign` are in `@6529-collections/stream-sdk/testing`;
  `listIndependentContract` needs `expectedFeeShare`; `settleEditionSale` returns
  `{ settled, voided, transactions }`; `stageIdentityChange` takes the whole `next` identity;
  `signReleaseAuthorization` needs `amount`; the hash functions take `instance.protocol` first.

## What the site must do itself

- Choose and trust an RPC. The library does not verify it.
- Switch the wallet's network.
- Names: the chain holds profile IDs and addresses. Names come from wherever the site keeps
  profiles.
- Lists at scale: `readWorks` and the history reads scan events from the instance's start on
  every call. That suits a testnet; a busy site wants an indexer and can use these reads to
  check it.
- Register consolidations: they are made in the 6529 delegation contract
  (`instance.delegation`), not in these contracts. The library reads them (`readIsWallet`,
  `readIsConsolidated`).
