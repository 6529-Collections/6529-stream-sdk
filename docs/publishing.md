# Publishing to npm

The library is on npm as `@6529-collections/stream-sdk`. The "Publish to npm" workflow publishes
each version with a provenance statement. It published the first, 0.1.0, on 2 December 2026.
A maintainer starts each release by hand, and no push, tag or merge publishes. A version number says nothing about maturity: the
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
   same pull request, update the status line of `README.md`, which names the newest version and
   what it adds. Write it so that it is true both before and after the publish: do not say
   which version npm has. The package carries `README.md` and `docs/` as they are on `main` when
   the workflow runs, so a later pull request cannot correct the pages inside a published
   version.

   Two more places name a version: the paragraph under the `npm ls` command in `README.md`, and
   the second paragraph of `docs/using-from-a-site.md`. They name the oldest version that can
   run the examples, which is 0.4.0 because the examples read `sepoliaR13`. Change them only
   when the examples start to need a newer version.
2. After the merge, open Actions on GitHub, choose "Publish to npm", choose Run workflow on `main`
   and type the version.

The package of version 0.3.0 was built before step 1 asked for such wording. Its `README.md` and
`docs/using-from-a-site.md` say that npm had version 0.2.0 on 10 December 2026 and tell the reader
to install from GitHub. Both statements were out of date once 0.3.0 was published.

The job runs only on `main`. It stops when the version you typed differs from `package.json`, or
when that version is already on npm. Otherwise it runs the type check, the lint, the unit tests and
the reference check, builds, runs `scripts/pack-test.sh` and publishes with a provenance statement.
`npm view @6529-collections/stream-sdk version` then prints the new version.

If the last step fails with `TLOG_CREATE_ENTRY_ERROR`, the public transparency log did not accept
the provenance statement. First run `npm view @6529-collections/stream-sdk version` to see that
npm still has the old version. Then read the status code in the error:

- With a status from 500 to 599, the log failed. <https://status.sigstore.dev> shows an outage
  while it lasts. Run the workflow again without changes when the log is back. On
  11 December 2026 three runs failed with status 500 during an outage, and the fourth published
  0.3.0.
- With any other status, do not run the workflow again until you know the cause. Status 409
  means the log already holds an equivalent entry, and a second run can fail the same way.

## A new instance

For a new deployment of the contracts, add one entry to
[`scripts/instances.mjs`](../scripts/instances.mjs). Then run the script in this repository, with
`--contracts` set to a checkout of the contracts repository:

```sh
node scripts/instances.mjs --contracts ../6529-stream
```

The run writes the instance's file, with its constant (`sepoliaR13` for the entry `sepolia-r13`),
and `src/generated/instances.ts`, which exports `instances` (every instance by name) and
`latestInstance`. For the newest instance it also writes the ABIs. The library carries one set of
ABIs, those of its newest instance. An older instance stays in the list only while every function
the library calls kept its shape. When one changed, remove the older entries, with their
generated files, vectors files, fixtures and rows in the tests. Say in `CHANGELOG.md` which
version still reads them. Version 0.4.0 removed r12 and r10 this way, because r13 changed what
`editionOf` and `itemOf` answer.

`npm test` and `npm run test:live` run once for each instance in the list, so a new instance
fails both until it has what the tests read:

1. `test/vectors/<name>.json`. `npm run vectors -- --contracts ../6529-stream --name <name>`
   writes it, as [`vectors/README.md`](../vectors/README.md) describes.
2. `test/fixtures/<name>-record.json`, a byte copy of the deployment record at the commit the
   entry names. From the contracts checkout, `git show <commit>:<record>` prints it.
3. Its row in `KNOWN` in [`test/guards.test.ts`](../test/guards.test.ts): the record's path, the
   start block and three addresses, typed by hand from the Sepolia page of the contracts
   repository.
4. Its sample work in `SAMPLE_TOKEN` in
   [`test/live/instance.test.ts`](../test/live/instance.test.ts), and a check of what the
   documents say about that work.
5. Its name in [`test/instances.test.ts`](../test/instances.test.ts). The first test there lists
   every instance and names the newest one, both typed by hand.

Then move what names the newest instance to the new one:

- `SAMPLE_TOKEN_ID` in `examples/sample.ts`, the instance in the four examples and in the fork
  suite (`test/fork/`), and the instance in `scripts/pack-test.sh` and `scripts/size.mjs`.
- The commit in the source links of the doc comments in `src/` and in `scripts/reference.mjs`.
  Check that each linked file exists at the new commit, then run `npm run reference`.
- `README.md`, `docs/using-from-a-site.md` and `vectors/README.md`.

Run `npm run test:fork` by hand, because no workflow runs it. Then publish a new version by the
steps of [Each release](#each-release).
