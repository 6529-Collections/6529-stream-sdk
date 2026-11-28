# 6529 Stream SDK

The reference TypeScript library for 6529 Stream: how to read a work, show it, verify it and use
the contracts.

> **Status: starting, pre-audit.** This repository was opened on 28 November 2026 and has no
> released code yet. The contracts it targets are pre-audit and run on the Sepolia test network
> only. Nothing here claims an audit, production readiness or correctness.

## What this is for

The 6529 Stream contracts live in
[6529-Collections/6529-works](https://github.com/6529-Collections/6529-works). A contract is only
as useful as how easily others can show and use its works correctly, so the code that does that
is published here, on its own, with no website code in it. The 6529.io pages are one consumer of
this library, the same as a marketplace, a wallet or your own site would be.

It is also here to be reviewed. A wrong hash or a wrong signature in a frontend can hurt a user
as surely as a fault in a contract.

## What it will contain

| Part | What it does |
| --- | --- |
| Addresses and interfaces | Generated from the deployment records of the contracts repository, never typed by hand |
| Hashing and signing | One implementation of every hash and signed message, tested against vectors produced by the Solidity code |
| Reading and display | A work's permanent facts, its files (from on-chain storage, Arweave or IPFS) checked against their hashes, and the state of its sale |
| Actions | Each thing a wallet can do (create, start, bid, settle, claim, release and the rest) as a plain function |
| Example app | A small app that runs against Sepolia |

Each function will name the contract function it calls and the rule it implements, so the
library can be checked against the code.

## Reporting a problem

Ordinary bugs: open an issue. Anything that could be exploited: do not open a public issue; see
[SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE).
