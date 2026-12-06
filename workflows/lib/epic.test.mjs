// That epic.mjs and its modules (lib/epic-*.mjs) load and build the workflow, without T3: `node lib/epic.test.mjs`.
import assert from "node:assert/strict";

// The modules only build their schemas and their workflow from T3's globals at import.
const any = new Proxy(function () {}, { get: () => any, apply: () => any });
Object.assign(globalThis, { Schema: any, Effect: any, T3: any, Option: any });
const epic = await import("../epic.mjs");

assert.ok(epic.default);
assert.ok(epic.EpicResult);
console.log("ok");
