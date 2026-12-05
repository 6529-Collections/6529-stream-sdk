# Publishing to npm

The library is on npm as `@6529-collections/stream-sdk`. The "Publish to npm" workflow published
version 0.1.0 on 2 December 2026, with a provenance statement. A maintainer starts each release by
hand, and no push, tag or merge publishes. A version number says nothing about maturity: the
package is pre-audit and for test networks only.

## What gets published

The package is the tarball `npm pack` writes: the built `dist/` (JavaScript and type declarations,
as ES modules), `README.md`, `LICENSE`, `NOTICE`, `CHANGELOG.md` and `docs/`. It holds no source,
tests, scripts or source maps, and a consumer runs no install script.

On every pull request, CI runs [`scripts/pack-test.sh`](../scripts/pack-test.sh). The script packs
the library and installs the tarball in an empty project with scripts off. It then imports the
package with Node and type-checks it under the `NodeNext` and `Bundler` module resolutions.

`npm run build && npm run size` prints the size of the package and what a page pulls in for six
typical imports. Each contract's ABI is its own module and the package is marked free of side
effects, so a bundler keeps only the ABIs of the functions a page uses.

## Trusted publishing

The workflow holds no npm token. npm accepts its upload because the package's settings name this
repository's workflow as a trusted publisher. That was set up for this package on 2 December 2026.
A package under a new name needs the same three steps, from the owner of the npm scope:

1. On npmjs.com, in the `@6529-collections` organization, create the package. npm adds a trusted
   publisher only to a package that has a version, so publish a bootstrap prerelease once by hand.
   From a clean checkout of `main`, run `npm ci`, `npm run build`,
   `npm version 0.1.0-bootstrap.0 --no-git-tag-version` and
   `npm publish --access public --tag bootstrap`. Do not commit the version change.
2. In the package's settings, add a trusted publisher: GitHub Actions, organization
   `6529-Collections`, repository `6529-stream-sdk`, workflow file `publish.yml`, environment
   `npm-publish`.
3. Optionally, require two-factor authentication and disallow tokens for the package.

Until step 2 is done, the workflow's last step fails and nothing is published.

## Each release

1. In a pull request, raise the version with `npm version <new> --no-git-tag-version`, which
   changes `package.json` and `package-lock.json`, and date the entry in `CHANGELOG.md`.
2. After the merge, open Actions on GitHub, choose "Publish to npm", choose Run workflow on `main`
   and type the version.

The job runs only on `main`. It stops when the version you typed differs from `package.json`, or
when that version is already on npm. Otherwise it runs the type check, the lint, the unit tests and
the reference check, builds, runs `scripts/pack-test.sh` and publishes with a provenance statement.
`npm view @6529-collections/stream-sdk version` then prints the new version.

## A new instance

For a new deployment of the contracts, add one entry to
[`scripts/instances.mjs`](../scripts/instances.mjs) and run the script from a checkout of the
contracts repository:

```sh
node scripts/instances.mjs --contracts ../6529-stream
```

The run writes the instance's constant (`sepoliaR10` for the entry `sepolia-r10`), the list
`instances` and `latestInstance`. Then publish a new version as above. The library carries one set
of ABIs, those of its newest instance. An older instance stays in the list only while every
function the library calls kept its shape.
