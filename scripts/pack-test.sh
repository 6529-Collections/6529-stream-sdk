#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# Packs the library exactly as `npm publish` would, installs the tarball in an empty project
# with install scripts turned off, and uses it the ways a consumer does: Node's own ESM
# loader, and TypeScript under the two module resolutions in use ("NodeNext" for Node,
# "Bundler" for Next.js, Vite and the like). Run after `npm run build`.
#
# VIEM_VERSION picks the viem the consumer has (default: the latest). The library's types are
# built against the newest viem; a consumer on an older one in the peer range must still
# type-check them.
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
work="$(mktemp -d)"
(cd "$root" && npm pack --silent --ignore-scripts --pack-destination "$work" >/dev/null)
cd "$work"

# What must and must not be in the tarball.
tar -tzf ./*.tgz > files.txt
for wanted in package/dist/index.js package/dist/index.d.ts package/dist/testing.js package/dist/generated/abis/Stream6529.js package/dist/generated/sepoliaR14.js package/README.md package/LICENSE package/NOTICE; do
  grep -qx "$wanted" files.txt || { echo "pack-test: the tarball lacks $wanted"; exit 1; }
done
if grep -E '^package/(src|test|scripts|vectors|examples|\.github)/|\.map$|\.test\.' files.txt; then
  echo "pack-test: the tarball holds files that are not for consumers"; exit 1
fi

printf '{ "name": "consumer", "private": true, "type": "module" }\n' > package.json
# --ignore-scripts: a consumer needs no script of this package (or of viem) to run.
viem="viem@${VIEM_VERSION:-latest}"
npm install --ignore-scripts ./*.tgz "$viem" >/dev/null
echo "pack-test: the consumer has $(node -p "require('viem/package.json').version" 2>/dev/null || node -e "import('node:fs').then((fs) => console.log(JSON.parse(fs.readFileSync('node_modules/viem/package.json', 'utf8')).version))") of viem"

cat > check.mjs <<'JS'
const sdk = await import("@6529-collections/stream-sdk");
const testing = await import("@6529-collections/stream-sdk/testing");
const abis = await import("@6529-collections/stream-sdk/abis");
const one = await import("@6529-collections/stream-sdk/abis/Stream6529");
const r14 = await import("@6529-collections/stream-sdk/instances/sepoliaR14");
if (sdk.sepoliaR13.chainId !== 11155111) throw new Error("wrong instance");
if (sdk.latestInstance !== sdk.sepoliaR13 || sdk.instances["sepolia-r13"] !== sdk.sepoliaR13 || Object.keys(sdk.instances).length !== 1) throw new Error("wrong list of instances");
if (r14.sepoliaR14 !== sdk.optInInstances["sepolia-r14"] || r14.sepoliaR14.capabilities.primarySaleTermsV1 !== true) throw new Error("wrong r14 opt-in");
if (typeof sdk.readWorkPage !== "function" || typeof testing.testProfile !== "function") throw new Error("missing export");
if (one.stream6529Abi !== abis.stream6529Abi || !Array.isArray(one.stream6529Abi)) throw new Error("the per-contract ABI is not the same module");
console.log(`pack-test: ${Object.keys(sdk).length} exports import from the packed library`);
JS
node check.mjs

# The types resolve for a consumer, under both resolutions, with no `skipLibCheck`.
cat > check.ts <<'TS'
import {
  createLogCache,
  defineInstance,
  describeError,
  isSignedBy,
  readSaleTerms,
  readWorkPage,
  sepoliaR13,
  instanceFromRecord,
  settleSale,
  type SaleTerms,
  type Sent,
  type StreamClients,
  type StreamInstance,
  type StreamTxRequest,
  type WorkPage,
} from "@6529-collections/stream-sdk";
import { stream6529Abi } from "@6529-collections/stream-sdk/abis/Stream6529";
import { englishAuctionAbi } from "@6529-collections/stream-sdk/abis";
import { testProfile } from "@6529-collections/stream-sdk/testing";
import type { Client } from "viem";

export async function page(client: Client, instance: StreamInstance = sepoliaR13): Promise<WorkPage> {
  return readWorkPage(client, instance, { tokenId: 1n });
}
export async function cachedPage(client: Client): Promise<WorkPage> {
  return readWorkPage(client, sepoliaR13, { tokenId: 1n }, { logSource: createLogCache(), logClient: client });
}
export async function terms(client: Client): Promise<SaleTerms> {
  return readSaleTerms(client, sepoliaR13);
}
export async function settle(client: Client, sent: StreamTxRequest[]): Promise<Sent> {
  const clients: StreamClients = {
    public: client,
    wallet: client,
    sendTransaction: (request) => {
      sent.push(request);
      return Promise.resolve("0x");
    },
  };
  return settleSale(clients, sepoliaR13, { tokenId: 1n });
}
export const used = [stream6529Abi.length, englishAuctionAbi.length, testProfile, instanceFromRecord, defineInstance, describeError, isSignedBy];
TS
for resolution in NodeNext Bundler; do
  module=$([ "$resolution" = NodeNext ] && echo NodeNext || echo ESNext)
  printf '{ "compilerOptions": { "noEmit": true, "strict": true, "target": "ES2022", "lib": ["ES2022", "DOM"], "types": [], "module": "%s", "moduleResolution": "%s" }, "files": ["check.ts"] }
' "$module" "$resolution" > tsconfig.json
  if "$root/node_modules/.bin/tsc" -p tsconfig.json > tsc.log 2>&1; then
    echo "pack-test: types resolve with moduleResolution $resolution"
  elif [ "${VIEM_OWN_TYPE_ERRORS_ALLOWED:-}" = 1 ] && ! grep -E '^(check\.ts|node_modules/@6529-collections/)' tsc.log >/dev/null; then
    # An old viem (or one of its own dependencies) may not type-check under today's
    # TypeScript. That is not this library's to fix; an error in this library's types, or in
    # code that uses them, still fails.
    echo "pack-test: with moduleResolution $resolution this library's types have no error; $(grep -c 'error TS' tsc.log) error(s) are in the consumer's viem itself:"
    grep 'error TS' tsc.log | cut -c1-160
  else
    cat tsc.log
    exit 1
  fi
done
