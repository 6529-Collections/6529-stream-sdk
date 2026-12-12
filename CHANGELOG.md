# Changelog

All notable changes to this library. It is pre-audit and for test networks only; until a 1.0
release, any version may change the API.

## Unreleased

Corrections to version 0.3.0. No address, ABI or protocol string changed. The entries that
start with "Result type" name what a site that uses 0.3.0 will notice in types and results.

- `licenseKey` hashes the identifier as text also when it reads as a hex number. For an
  identifier such as `0xABCD` it answered another key than the contracts compute. Every other
  identifier keeps its key.
- The size limits of the contracts are exported: the nine bounds of `Limits.sol`
  (`MAX_PARTIES`, `MAX_MEDIA_FILES`, `MAX_LICENSE_ID_BYTES`, `MAX_LOCATORS_PER_FILE`,
  `MAX_URI_BYTES`, `MAX_RECORD_BYTES`, `MAX_ARTISTS`, `MAX_PREVIEW_BYTES`, `MAX_PROOF_DEPTH`)
  and the content store's `MAX_CHUNKS` and `MAX_MIME_LENGTH`.
- `buildItem` refuses a media list of more than 32 files. `startCuratedSale`,
  `startIndependentSale` and `openRecord` refuse, before anything is signed or sent, a media
  list that no record can list for the item. The starts refuse it also for an item that is
  minted already.
- `prepareFile` refuses a file of more than 100,659,200 bytes. `storeFile` checks the prepared
  file against the content store's rules, checks the chain first, and simulates
  `registerManifest` before it writes the first chunk. It refuses a chunk that does not hash
  to its chunk hash: the store would keep it, and the file would never be complete.
- `attestFileComplete` sends `attestComplete` for a file whose chunks are all stored and that
  nobody attested yet. Before, it sent nothing for such a file and answered `complete: true`.
  It refuses a `chunksPerCall` or `maxTransactions` that is not a whole number in range. After
  each transaction it reads the attested prefix at the block of that receipt.
- `previewCuratedItem` refuses a proof of more than 32 nodes, as the package registry does when
  the sale starts. `signMove` and `acceptPackage` use that preview.
- An action follows a transaction that the wallet's user replaced while it was pending. The same
  call at a higher fee counts as the transaction sent. A cancellation or a different call throws
  the new `TransactionReplacedError` (`TRANSACTION_REPLACED`).
- An action asks the wallet client for its chain again immediately before every signature, and
  immediately before it hands a transaction to a site's own `sendTransaction`.
- `storeFile`, `settleEditionSale` and `attestFileComplete` throw the new
  `IncompleteActionError` (`ACTION_INCOMPLETE`) when a step fails after an earlier transaction
  was mined. It holds the mined hashes, the step that failed and the failure as `cause`.
  `describeError` and `revertName` read the contract's error from `cause`, and
  `isContractRevert` is false for the error itself.
- `StreamClients` takes `onTransactionSubmitted`, which is told of every transaction's hash
  before the action waits for the receipt. The action does not wait for it, and ignores an
  error it throws and a promise of it that rejects.
- `scanEvents` checks the chain of the client it scans, also without a `logClient`.
  `settleEditionSale` checks both clients before its first read, so it needs a wallet on the
  instance's chain also for a sale that is settled already.
- `readSaleHistory` orders a sale's events by block and log index. Bids and a settlement that
  share a block with the latest start, and come before it, are no longer listed under it.
- `signReleaseAuthorization` refuses the largest `uint256` as an exact amount, because the
  ledger reads it as everything releasable. Pass `"all"` for that.
- `readMintedToken`, `readContentState` and `readWork` read a burn only from the token's
  `ERC721NonexistentToken` error. Any other failure of that read is now thrown. Before, it was
  read as a burn.
- `readWorkPage` asks the token for the work's facts once, at one block, and reads the item, the
  mint, the files and the royalty vault for exactly those facts. Each check is computed from the
  parts returned, and a verified file is described by the manifest its bytes were checked
  against.
- `readWork` takes an optional fourth argument, `{ blockNumber }`.
- `orOnRevert` takes an optional third argument, the name of the one contract error that
  answers the fallback.
- `chunkData` and `assertDecoded` are exported from the package. The reference listed them, and
  only their own modules exported them.
- The development dependencies that `npm audit fix` updates in place are updated in the
  lockfile: cross-spawn, minimatch, ws and viem. The package has no runtime dependency.
- `fetchFile`, `fetchWorkFile`, `verifyStored` and `verifyFetched` return no bytes for a
  manifest whose chunks and declared SHA-256 disagree. Before, bytes with the declared SHA-256
  from a gateway verified for such a file. A gateway's bytes for a file stored as it is must
  now match the chunk hashes as well. The decoded media of a gzip or base64 file from a
  gateway is checked against the SHA-256 alone, as before.
- `readWorkMint`, `readWorkItem` and `readWorkPage` answer for a burned work whose content was
  released and minted again as another token. Before, they threw `MISMATCH`.
- `releaseFromVault`, `releaseFromVaultTo`, `releaseSigned` and `collectRoyalties` create a
  vault nobody has created before they release from it. A sale started with a first bid creates
  neither of a work's vaults, and a release of what they hold reverted with
  `WalletNotDeployed`. The new `createVault` creates a vault on its own. `claimMany` creates
  none.
- `readRoyaltyVault` and `readWorkPage` find the payees of a royalty vault nobody has created,
  from the work's sale. Before, they answered `split: null` for it, and `collectRoyalties`
  answered null while royalties waited at the address. The seller vault among a royalty
  vault's payees is the one the work's sale names.
- Result type: `Sent` gains the required `submittedHash`, and `Sent.hash` is the hash of the
  transaction that was mined. A site that builds a `Sent` of its own must add the field.
- Result type: `attestFileComplete` returns `FileAttestation`, which adds `completeThrough` and
  `chunkCount` to `complete` and `transactions`.
- Result type: `claimMany` returns `amounts`, what each item paid, and `failed`, the items the
  router skipped with the ledger's reason (`FailedClaim`). It throws `MISSING_EVENT` when the
  receipt has neither event for an item. An amount is the item's own release: the network's
  share that the ledger pays along with another item is the amount of no item.
- Result type: `openRecord` returns `onChainComplete`. With `completed: null` it tells a record
  that was complete already from one whose files are not all stored yet.
- Result type: `fetchFile` and `fetchWorkFile` return `manifest`, the manifest the bytes were
  checked against.
- Result type: `Split` gains the required `created`, whether the ledger has created the vault.
  A site that builds a `Split` of its own must add the field. `releaseFromVault`,
  `releaseFromVaultTo`, `releaseSigned` and `collectRoyalties` return `vaultCreated`: the
  transaction that created the vault first, or null.
- Result type: `WorkPage` gains `blockNumber` and `royaltyVaultError`. On `WorkPageFile`, the
  attributes `sha256`, `length`, `chunkCount`, `encoding`, `mimeType`, `digestKind`, `onChain`
  and `locators` can be null, and an `unavailable` check can carry `cause`. A file whose
  description cannot be read no longer fails the page.

## 0.3.0 (10 December 2026)

For Sepolia r12, the instance deployed on 10 December 2026 from the contracts at `75eb6977`.

- Sepolia r12 (`sepoliaR12`) is the newest instance and `latestInstance`. Sepolia r10
  (`sepoliaR10`) stays, and `instances` lists both by name.
- The ABIs are r12's. Next to r10's they add two errors and change no function or event:
  `NotRecordsModule` on `WorkRules`, and `IndependentStreamModuleMissing` on `StreamTerms`. The
  library still calls r10 with them.
- A site that used `latestInstance`, or the last entry of `instances`, now reads r12: other
  addresses, a start block of 12,310,651 and none of r10's works. Name `sepoliaR10` to keep
  reading r10.
- On r12 a 1/1 sale runs 24 hours, where r10's runs one hour. `readSaleTerms` and `readSale`
  give the length. On r12 `finalizeRecord` from a wallet outside the artist's account reverts
  with `NotRecordsModule` when the instance's `WorkRules` is no longer the token's records
  module.
- No export was removed or renamed, and no function's arguments or result changed. r12 has
  r10's protocol strings (signing domains, hash labels, module slots), and r10's governance
  table at its own addresses: the same network account, roles, holders, governed functions and
  settings.
- The examples, the README's first example and the fork suite read r12. The sample work is
  token 1, "Harbor Lights", a 1/1 whose art is on chain. The unit tests and the live tests run
  once for each instance, each against its own Solidity vectors and deployment record.
- The source links in the doc comments and in `docs/reference.md` point at `75eb6977`.

## 0.2.0 (5 December 2026)

Asked for by the first site that switched to the library. Checked against the contracts at
the same commit as 0.1.0; no protocol value changed.

- `defineInstance(base, definition)` makes an instance for a deployment the library has no
  generated one for: its addresses, start block and, where they differ, the names its
  contracts were compiled with. The ABIs stay the base's.
- Reads that scan events take `logSource` (answers the event queries in place of a fresh scan;
  `createLogCache()` is an in-memory one that scans only new blocks) and `logClient` (a second
  client for the log requests). `readWorkPage` now passes its scan options to the edition's
  cap lookup too.
- `StreamClients` takes `sendTransaction` and `signTypedData`: a site's own sender and
  signer. Every action hands them each transaction (calldata, value, the call it encodes) and
  each EIP-712 message, and keeps its checks, simulation and receipt wait. `txRequest` builds
  the same request for a call of the site's own.
- `decodeStreamMintRequest` and `decodeIndependentMint` read stored request bytes;
  `decodeStartCalldata` also returns the curated move (nonce, deadline, signature) and the
  Independent consents. `mediaMatchesItem` checks a media list against its item.
- `readSaleTerms` reads what a new sale would run under: the opening bid and least raise for
  ETH from the auction's own asset allowlist, the sale's length and anti-snipe window, and
  when an edition sale closes. The `AssetAllowlist` ABI is shipped
  (`/abis/AssetAllowlist`), and `addresses` gains `assetAllowlist`, `dependencyRegistry`,
  `entropyModule` and `governanceConfigurator`.
- A vault payee whose account is frozen, or has a pending change that moves its payout, has
  `paidTo: null` with `paused` (`"frozen"` or `"changing"`) and `heldFor`. Before, `paidTo`
  was the zero address in that case, which was wrong.
- `readNetwork` also finds the accounts granted a role after launch, from the access
  manager's `RoleGranted` events (`readRoleGrants`), and still asks `hasRole` for each.
- CI type-checks the built types in a project that has viem 2.52.2 and one that has 2.21.0
  (the lower end of the peer range), besides the latest. With 2.52.2 and the latest there is
  no error. With 2.21.0 the library's types have none; one error is inside a dependency of
  that viem itself under today's TypeScript, so a project on a viem that old needs
  `skipLibCheck`.
- `HistoryUnavailableError` takes no block range when what the provider lacks is not one
  (`fromBlock` and `toBlock` are then null, and `what` names it). `readWorkItem` throws it for
  a start transaction the provider has pruned, where it threw viem's "not found" before.
- Every library error has `contractError`: the contract's own error name it stands for, or
  null. `describeError` describes anything thrown (code, contract error and its arguments,
  user refusal), `isStreamSdkError` recognises a library error without `instanceof`, and
  `revertName` and `orOnRevert` are exported.
- `readContentState` says whether a content can be minted on a token contract: unused, live,
  or burned, and for a burned one whom the network released it to and whether the item is
  barred. `readMintedToken` is unchanged.
- `ecdsaSignatureProblem`, `isEcdsaSignature`, `recoverTypedDataSigner` and `isSignedBy` check
  a plain wallet's signature the way the contracts do: 65 bytes with `v` 27 or 28, or 64 bytes
  (ERC-2098), low `s` in both.
- A raw call the node reports as "execution reverted" counts as a revert in `orOnRevert` and
  `isContractRevert`, so a setting whose getter reverts reads as unknown in `readNetwork`
  where it threw before.

## 0.1.0 (2 December 2026)

The first release, for the Sepolia r10 instance of 6529 Stream. (It was developed against
r9; r10 is the same contracts under their final names, and replaces it here.)

- Addresses, ABIs, the protocol's strings (EIP-712 domains, hash labels, module slots) and the
  governance table, generated from the contracts repository. A chain guard on every read and
  action.
- Every hash and all twelve EIP-712 messages the contracts check, tested against vectors the
  Solidity code produced.
- Reads: a whole work page in one call, works, items, files, metadata, editions, vaults, sales,
  edition sales, accounts, statements, and the governance of the instance.
- Files fetched from the content store, Arweave or IPFS and checked against their file ID.
- Actions for the curated flow through the test gate, the Independent flow, bidding, settling,
  claiming, vault releases, record changes, consents and account changes, each run on a local
  fork.
- Examples, a generated reference of every function, and CI.
- Ready to be published to npm, not yet published: prebuilt ES modules and types, no install
  script, one module per contract ABI (`/abis/<Contract>`), and a publish workflow that only a
  maintainer can start and that holds no token.
- A vault payee says how it is named (`kind`), where its money goes (`paidTo`) and, through
  `canRelease(payee, viewer)`, who can take it out; `account` is null for a payee named by
  artist ID. A work page's `sources` say when a part was decoded from a transaction, and which.
- An edition reports three separate numbers: copies minted, the sealed maximum
  (`sealedMaximum`, a ceiling and not a count) and the creator's original cap.
- The Independent consent tag is read from the source in either form: a string inside the
  encoding (r9) or a hashed constant (later code).
- Sepolia r10 (`sepoliaR10`) is the instance; r9 is removed. r10's signing domains and hash
  labels say "6529 Stream", its Independent consent tag is a hashed constant, and its
  registry checks an item in full before anyone has accepted (`previewCuratedItem` now always
  answers from the chain). The test gate's ABI is generated like every other.
- The sample work the examples, the README and the live tests read is token 2 on r10, a
  settled edition master whose art is on chain.
- An event scan asks again, a few times, when a public RPC answers that the block range is
  beyond its head (one of its nodes being a block behind another).
- A provider that has pruned the old logs a read needs (EIP-4444, error 4444) gets a
  `HistoryUnavailableError` (`HISTORY_UNAVAILABLE`) that says so, after a few more tries. The
  README says which provider the reads need; the examples and live tests read through a list
  of two (`examples/rpc.ts`).
- `instances`, `latestInstance` and `instanceFromRecord`, so a new instance needs no change
  in a consumer beyond its name.
