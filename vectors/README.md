# Solidity test vectors

The TypeScript in this repository is tested against values the Solidity code itself produced.
This folder holds the test that produces them.

## What is here

- [`SdkVectors.t.sol`](SdkVectors.t.sol): a Foundry test for the contracts repository,
  [6529-stream](https://github.com/6529-Collections/6529-stream). It is not part of that
  repository; the vectors command copies it into a checkout, runs it and removes it again. It
  deploys the whole test stack through the contracts repository's own integration fixtures and
  prints one value per line: `SDKVEC <path> <hex|uint|str> <value>`.
- `../test/vectors/<instance>.json`: the collected output for one instance (today
  [`sepolia-r9.json`](../test/vectors/sepolia-r9.json)), with the commit of the contracts
  repository it came from and the SHA-256 of the test that made it.

## What counts as a vector

- A **hash** (item hash, leaf, media hash, license key, file ID, sale ID, listing subject and
  the rest) is what the contract's or library's own function returned.
- A **package tree** has every proof checked by the contracts' own `isItem` before it is printed.
- A **signed message** is printed only after the real contract accepted the signature in a
  real call (acceptance, move, approval, registration, listing consent, collaborator consent,
  royalty change, relicense, renounce), or its digest came from the contract's own view
  function (identity change, replacement, release authorization, statement authorization).
- A **byte encoding** (start requests, edition `open` data, deploy configurations) is the
  bytes the real call was made with.
- An **EIP-712 domain name** is what each deployed contract reports about itself
  (`eip712Domain()`, EIP-5267). The tests compare the generated `instance.protocol` strings
  with these, so a domain name that was generated wrongly, or that changed in the contracts,
  fails a test.

## The test keys

Signers are test keys derived from a label, the way forge's `makeAddrAndKey` derives them: the
private key is `keccak256` of the label's bytes. The vectors file holds only the labels (for
example `sdk vector artist`). The TypeScript test derives the same keys, signs the same
messages and expects the same signature bytes. These keys guard nothing.

## Producing the file again: one command

You need [Foundry](https://getfoundry.sh) and a checkout of the contracts repository with its
submodules, at a commit whose `src/` is the instance's source commit.

```sh
npm run vectors -- --contracts ../6529-stream --name sepolia-r9
npm test
```

The command refuses to write if the checkout has changes under `src/`, `script/`, `lib/` or
`foundry.toml`, if its `src/` differs from the instance's `sourceCommit`, or if the forge run
did not pass. The file it writes is the same for the same commit: nothing in the test depends
on the time or on randomness.

## When the contracts change

When the contracts are renamed or a new instance is deployed:

1. `npm run generate -- --contracts <checkout> --name <instance> --record <record> --flows <flows>`
   writes the instance's addresses, ABIs and protocol strings.
2. If an identifier the test imports was renamed in the contracts (a library or a fixture),
   change that import in `SdkVectors.t.sol`. Nothing else in it names the protocol's strings:
   they are read from the deployed contracts.
3. `npm run vectors -- --contracts <checkout> --name <instance>`, then `npm test`.

The current file was produced at
[`034b3131`](https://github.com/6529-Collections/6529-stream/commit/034b31312eea83222b65489d0dad5913bedafb50).
The contracts under `src/` are unchanged between that commit and `355a7a71`, the commit the
Sepolia r9 instance was deployed from.
