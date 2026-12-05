# Solidity test vectors

The unit tests compare the TypeScript in this repository with values the Solidity code itself
produced. `SdkVectors.t.sol`, in this folder, is the Foundry test that produces them.

## What is here

- [`SdkVectors.t.sol`](SdkVectors.t.sol): a Foundry test for the contracts repository,
  [6529-stream](https://github.com/6529-Collections/6529-stream). That repository does not
  hold it: `npm run vectors` copies it into a checkout, runs it and removes the copy. The test
  deploys the whole test stack through the contracts repository's own integration fixtures and
  prints one value per line, as `SDKVEC <path> <hex|uint|str> <value>`.
- `../test/vectors/<instance>.json`: the collected output for one instance (today
  [`sepolia-r10.json`](../test/vectors/sepolia-r10.json)), with the commit of the contracts
  repository it came from and the SHA-256 of the test that made it.

## What counts as a vector

- A hash is what the contract's or library's own function returned. The hashes are the item
  hash, leaf, media hash, license key, file ID, sale ID, statement subject key, listing subject,
  Independent Stream consent and work state hash.
- A package tree has every proof checked by the contracts' own `isItem` before it is printed.
- A signed message is printed only after the real contract accepted its signature in a
  real call, or after the contract's own view function returned its digest. A call proves nine
  messages: acceptance, move, approval, registration, listing consent, collaborator consent,
  royalty change, relicense and renounce. A view function proves four: identity change,
  replacement, release authorization and statement authorization.
- A byte encoding is the bytes the real call was made with. That holds for the start requests,
  the deploy configurations and the curated edition `open` data. The Independent Stream edition
  `open` data is `abi.encode` of the item, and the test makes no call with it.
- An EIP-712 domain name is what each deployed contract reports about itself
  (`eip712Domain()`, EIP-5267). The tests compare the generated `instance.protocol` strings
  with these, so a domain name that was generated wrongly, or that changed in the contracts,
  fails a test.

## The test keys

Signers are test keys derived from a label, the way forge's `makeAddrAndKey` derives them: the
private key is `keccak256` of the label's bytes. The vectors file holds only the labels, such
as `sdk vector artist`. The TypeScript test derives the same keys, signs the same messages and
expects the same signature bytes. These keys guard nothing.

## Produce the file again

You need [Foundry](https://getfoundry.sh) and a checkout of the contracts repository with its
submodules, at a commit whose `src/` is the instance's source commit.

```sh
npm run vectors -- --contracts ../6529-stream --name sepolia-r10
npm test
```

The first command writes `test/vectors/sepolia-r10.json`, and `npm test` then checks the
TypeScript against it. The command exits with a `make-vectors:` error and writes nothing when one of its
checks fails. Three of them concern the checkout and the run:

- the checkout has changes under `src/`, `script/`, `lib/` or `foundry.toml`;
- its `src/` differs from the instance's `sourceCommit`;
- the forge run did not pass.

The others concern the arguments and the test's output: a missing `--contracts` or `--name`, an
instance `src/generated/` does not hold, and output with no `SDKVEC` line, a repeated path or an
incomplete list.

The same commit gives the same file, because nothing in the test depends on the time or on
randomness.

## When the contracts change

After a rename in the contracts or the deployment of a new instance:

1. `npm run generate -- --contracts <checkout> --name <instance> --record <record> --flows <flows>`
   writes the instance's addresses, ABIs and protocol strings.
2. If an identifier the test imports was renamed in the contracts (a library or a fixture),
   change that import in `SdkVectors.t.sol`. Nothing else in it names the protocol's strings:
   they are read from the deployed contracts.
3. `npm run vectors -- --contracts <checkout> --name <instance>` writes the new vectors file.
   Then run `npm test`.

The current file was produced at
[`c6d49658`](https://github.com/6529-Collections/6529-stream/commit/c6d4965861907841519cf3878c9db7052424a9a0),
the commit the Sepolia r10 instance was deployed from.
