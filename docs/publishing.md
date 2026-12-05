# Publishing to npm

The library is on npm as `@6529-collections/stream-sdk`. The "Publish to npm" workflow published
version 0.1.0 on 2 December 2026, with a provenance statement. A maintainer starts each release by
hand, and no push, tag or merge publishes. A version number says nothing about maturity: the
package is pre-audit and for test networks only.

## What gets published

The package is the tarball `npm pack` writes: the built `dist/` (JavaScript and type declarations,
as ES modules), `README.md`, `LICENSE`, `NOTICE`, `CHANGELOG.md` and `docs/`. It holds no source,
tests, scripts or source maps, and a consumer runs no install script.

On every pull request, the CI workflow runs [`scripts/pack-test.sh`](../scripts/pack-test.sh). The
script packs the library and installs the tarball in an empty project with install scripts turned
off. It then imports the package with Node and type-checks it under the `NodeNext` and `Bundler`
module resolutions.

`npm run build && npm run size` prints the size of the package and what a page pulls in for six
typical imports. Each contract's ABI is its own module, and `package.json` sets `sideEffects` to
`false`, so a bundler can drop the ABIs a page does not use. The last column of the table lists
the ABIs each import pulls in: on 5 December 2026, 1 for `placeBid`, 11 for `readWorkPage` and 26
for the whole library.

## Trusted publishing

The workflow holds no npm token. npm accepts its upload because the package's settings name this
repository's workflow as a trusted publisher. That was set up for this package on 2 December 2026.
npm lists two versions from before 0.1.0. `0.1.0-bootstrap.0` is the prerelease that step 1
below publishes. `0.0.0-stage` appeared at 08:22 UTC on 2 December 2026, two minutes before it.
No file in this repository publishes it.

For a package under a new name, the owner of the npm scope does steps 1 and 2. Step 3 is optional.

1. Publish a bootstrap prerelease once by hand, in the `@6529-collections` organization. The
   package must exist first, because you add a trusted publisher in the package's settings on
   npmjs.com, as npm's [trusted publishing page](https://docs.npmjs.com/trusted-publishers)
   describes. From a clean checkout of `main`, run `npm ci`, `npm run build`,
   `npm version 0.1.0-bootstrap.0 --no-git-tag-version` and
   `npm publish --access public --tag bootstrap`. Do not commit the version change.
2. In the package's settings, add a trusted publisher: GitHub Actions, organization
   `6529-Collections`, repository `6529-stream-sdk`, workflow file `publish.yml`, environment
   `npm-publish`.
3. In the package's settings, under Publishing access, select "Require two-factor authentication
   and disallow tokens".

Until step 2 is done, the workflow's last step fails and nothing is published.

## Each release

1. In a pull request, raise the version with `npm version <new> --no-git-tag-version`, which
   changes `package.json` and `package-lock.json`, and date the entry in `CHANGELOG.md`. In the
   same pull request, update each place that says which version is on npm. `README.md` has two,
   the status line and the paragraph above the install from GitHub.
   `docs/using-from-a-site.md` has one, its second paragraph.
2. After the merge, open Actions on GitHub, choose "Publish to npm", choose Run workflow on `main`
   and type the version.

The job runs only on `main`. It stops when the version you typed differs from `package.json`, or
when that version is already on npm. Otherwise it runs the type check, the lint, the unit tests and
the reference check, builds, runs `scripts/pack-test.sh` and publishes with a provenance statement.
`npm view @6529-collections/stream-sdk version` then prints the new version.

## A new instance

For a new deployment of the contracts, add one entry to
[`scripts/instances.mjs`](../scripts/instances.mjs). Then run the script in this repository, with
`--contracts` set to a checkout of the contracts repository:

```sh
node scripts/instances.mjs --contracts ../6529-stream
```

The run writes the instance's file, with its constant (`sepoliaR10` for the entry `sepolia-r10`),
and `src/generated/instances.ts`, which exports `instances` (every instance by name) and
`latestInstance`. For the newest instance it also writes the ABIs. Then publish a new version by the steps of
[Each release](#each-release). The library carries one set of ABIs, those of its newest instance. An older instance stays
in the list only while every function the library calls kept its shape.
