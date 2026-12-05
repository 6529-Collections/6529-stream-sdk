# Security policy

Neither this library nor the contracts it targets has been audited. Do not use them to hold value.

## Reporting a vulnerability

Do not open a public issue for an exploitable vulnerability.

Report it through GitHub private vulnerability reporting, which is turned on for this
repository:
<https://github.com/6529-Collections/6529-stream-sdk/security/advisories/new>

The repository names no other private contact. If that form is unavailable, keep exploit details
out of public channels.

Include the affected file, the impact and its preconditions, and the commit you tested. Add a
minimal proof of concept if you can share one without putting anyone's funds at risk. Never
include private keys or secrets.

Report a fault in the contracts themselves to the contracts repository:
<https://github.com/6529-Collections/6529-stream/security/advisories/new>

## Known limits

- The library does not verify your RPC. It takes from the RPC which file IDs, item hash, owner,
  sale state and locators belong to a token. An RPC that lies about those can present a
  different, self-consistent work, and every local check still passes. Only a light client
  removes that trust, and the library has none.
- A `logSource` you pass is trusted like the RPC's own answer.
- A file the library reports as verified has the bytes the work commits to. It can still run code
  in a page: the content store accepts any file type, including SVG, HTML and JavaScript.
  `displayAdvice` says how to show each type without giving it power over the page.
- Text from a record, a collection name, a statement URI or token metadata is whatever its author
  wrote. Escape it before you show it.
- The default gateways (`arweave.net`, `ipfs.io`, `dweb.link`) are public services that see the
  IP address of whoever fetches a file. To keep that address from them, pass your own in `gateways`.
  A gateway can also fail to serve a file.
- The library takes signature deadlines from the chain's clock, as the RPC reports it. It refuses
  a block time more than a day from the computer's clock, so an RPC can shift a deadline by up to
  a day. `allowClockDifference` and `allowClockDifferenceForTests` turn that check off. They are
  for local forks only.
- `isSignedBy` checks a plain wallet's signature. A contract wallet's signature can only be
  checked on chain.
- CI does not run Foundry, so it trusts the committed vector file. No workflow runs the fork
  suite: a maintainer runs it by hand.
- Only releases of ETH are tested. A vault can release another asset, and no test covers that.
- `defineInstance` has unit tests and has not been run against a second deployment.
- The library refuses a chain that is not a test network.
