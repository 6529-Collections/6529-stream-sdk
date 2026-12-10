// SPDX-License-Identifier: Apache-2.0
import { readFileSync } from "node:fs";

import { instances, latestInstance, type DeploymentRecord, type StreamInstance } from "../../src/index.js";

/**
 * The instance the unit tests run against, with its Solidity vectors and its deployment record.
 *
 * vitest.config.ts runs the whole unit suite once for each instance of the library and names
 * it in STREAM_TEST_INSTANCE. A run without the variable uses the newest instance. Each
 * instance therefore needs test/vectors/<name>.json and test/fixtures/<name>-record.json.
 */
const name = process.env["STREAM_TEST_INSTANCE"] ?? latestInstance.name;
const found = instances[name];
if (!found) throw new Error(`STREAM_TEST_INSTANCE names no instance of this library: ${name}`);

export const instance: StreamInstance = found;

/** The values the Solidity code produced for this instance: see vectors/README.md. */
export const vectors: any = JSON.parse(readFileSync(new URL(`../vectors/${name}.json`, import.meta.url), "utf8"));

/**
 * A copy of the instance's deployment record, as the contracts repository holds it at the
 * commit the instance names (`instance.record` at `instance.recordCommit`).
 */
export const record = JSON.parse(readFileSync(new URL(`../fixtures/${name}-record.json`, import.meta.url), "utf8")) as DeploymentRecord;
