# Publishing to npm

For the maintainers. The library is built to be published as `@6529-collections/stream-sdk`.
Publishing is a decision for the package's owner; nothing publishes by itself, and the
package stays pre-audit and for test networks only whatever its version.

## What gets published

`npm pack` is the package: the built `dist/` (JavaScript and type declarations, ES modules),
`README.md`, `LICENSE`, `NOTICE`, `CHANGELOG.md` and `docs/`. No source, tests, scripts or
source maps. A consumer runs no install script. CI packs the library on every pull request,
installs the tarball in an empty project with scripts off, imports it with Node and
type-checks it under the `NodeNext` and `Bundler` module resolutions
([`scripts/pack-test.sh`](../scripts/pack-test.sh)).

`npm run build && npm run size` prints the size of the package and what a page pulls in for
typical imports. Each contract's ABI is its own module and the package is marked free of
side effects, so a bundler keeps only the ABIs of the functions a page uses.

## One-time set-up, by the owner of the npm scope

The workflow holds no npm token. It uses npm's trusted publishing:

1. On npmjs.com, in the `@6529-collections` organisation, create the package. A first
   version must exist before a trusted publisher can be added to it, so publish a bootstrap
   prerelease once by hand, as the organisation did for its other packages. From a clean
   checkout of `main`: `npm ci`, `npm run build`,
   `npm version 0.1.0-bootstrap.0 --no-git-tag-version`, then
   `npm publish --access public --tag bootstrap`. Do not commit the version change. The
   real `0.1.0` is then published by the workflow, with a provenance statement.
2. In the package's settings, add a trusted publisher: GitHub Actions, organisation
   `6529-Collections`, repository `6529-stream-sdk`, workflow file `publish.yml`,
   environment `npm-publish`.
3. Optionally require two-factor authentication and disallow tokens for the package.

Until step 2 is done, the workflow's last step fails and nothing is published.

## Each release

1. In a pull request: raise `version` in `package.json` (and `package-lock.json`, with
   `npm version <new> --no-git-tag-version`), and date the entry in `CHANGELOG.md`.
2. After it is merged, on GitHub: Actions, "Publish to npm", Run workflow, on `main`, and type
   the version. The workflow refuses any other branch, a version that does not match
   `package.json`, and a version that is already on npm. It runs the checks, builds, tests
   the tarball and publishes with a provenance statement.

## A new instance

A new deployment of the contracts (r11, say) is one entry in
[`scripts/instances.mjs`](../scripts/instances.mjs) and one run of it; the entry's constant
(`sepoliaR10`), the list `instances` and `latestInstance` are generated. Then a new version
is published as above. An older instance stays in the list only while every function the
library calls kept its shape, because the library carries one set of ABIs, those of its
newest instance.
