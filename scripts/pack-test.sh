#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# Packs the library, installs the tarball in an empty project and imports it: what a user's
# first minute looks like. Run after `npm run build`.
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
work="$(mktemp -d)"
(cd "$root" && npm pack --silent --pack-destination "$work" >/dev/null)
cd "$work"
printf '{ "name": "consumer", "private": true, "type": "module" }\n' > package.json
npm install ./*.tgz viem >/dev/null
cat > check.mjs <<'JS'
const sdk = await import("@6529-collections/stream-sdk");
const testing = await import("@6529-collections/stream-sdk/testing");
if (sdk.sepoliaR9.chainId !== 11155111) throw new Error("wrong instance");
if (typeof sdk.readWorkPage !== "function" || typeof testing.testProfile !== "function") throw new Error("missing export");
console.log(`pack-test: ${Object.keys(sdk).length} exports import from the packed library`);
JS
node check.mjs
