# Solidity test vectors

The TypeScript in this repository is tested against values the Solidity code itself produced.
This folder holds the test that produces them.

## What is here

- [`SdkVectors.t.sol`](SdkVectors.t.sol): a Foundry test for the contracts repository,
  [6529-works](https://github.com/6529-Collections/6529-works). It is not part of that
  repository; it is copied into a checkout to run. It deploys the whole test stack through
  6529-works' own integration fixtures and prints one value per line:
  `SDKVEC <path> <hex|uint|str> <value>`.
- [`../test/vectors/solidity.json`](../test/vectors/solidity.json): the collected output, with
  the commit of 6529-works it came from and the SHA-256 of the test that made it.

## What counts as a vector

- A **hash** (item hash, leaf, media hash, license key, file ID, sale ID, listing subject and
  the rest) is what the contract's or library's own function returned.
- A **package tree** has every proof checked by `WorksHashing.isItem` before it is printed.
- A **signed message** is printed only after the real contract accepted the signature in a
  real call (acceptance, move, approval, registration, listing consent, collaborator consent,
  royalty change, relicense, renounce), or its digest came from the contract's own view
  function (identity change, replacement, release authorization, statement authorization).
- A **byte encoding** (start requests, edition `open` data, deploy configurations) is the
  bytes the real call was made with.

## The test keys

Signers are test keys derived from a label, the way forge's `makeAddrAndKey` derives them: the
private key is `keccak256` of the label's bytes. The vectors file holds only the labels (for
example `sdk vector artist`). The TypeScript test derives the same keys, signs the same
messages and expects the same signature bytes. These keys guard nothing.

## Producing the file again

You need [Foundry](https://getfoundry.sh) and a checkout of 6529-works with its submodules.

```sh
# in the 6529-works checkout, at the commit you want vectors from
mkdir -p test/sdk
cp <this repository>/vectors/SdkVectors.t.sol test/sdk/SdkVectors.t.sol
forge test --match-path test/sdk/SdkVectors.t.sol -vv > forge-output.txt

# in this repository
node scripts/collect-vectors.mjs --works <6529-works> --output <6529-works>/forge-output.txt
npm test
```

`collect-vectors.mjs` refuses to write if the forge run did not pass, if the test in the
checkout differs from the one here, or if the checkout has changes under `src/`, `script/`,
`lib/` or `foundry.toml`. The file it writes is the same for the same commit: nothing in the
test depends on the time or on randomness.

The current file was produced at 6529-works
[`034b3131`](https://github.com/6529-Collections/6529-works/commit/034b31312eea83222b65489d0dad5913bedafb50).
The contracts under `src/` are unchanged between that commit and `355a7a71`, the commit the
Sepolia r9 instance was deployed from.
