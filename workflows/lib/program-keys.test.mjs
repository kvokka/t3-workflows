// The order of a program's runs by their keys (lib/program-keys.mjs), without T3: `node lib/program-keys.test.mjs`.
import assert from "node:assert/strict";

// The module only builds its schemas from T3's globals at import.
const any = new Proxy(function () {}, { get: () => any, apply: () => any });
Object.assign(globalThis, { Schema: any, Effect: any, T3: any, Option: any });
const { newestFirst } = await import("./program-keys.mjs");

// The milestone decides, then the attempt, then the build after QA, however large the one after it is.
const order = ["p/m2", "p/m1.1000", "p/m1.2", "p/m1/qa100", "p/m1/qa99", "p/m1"];
assert.deepEqual(newestFirst([...order].reverse().map((key) => ({ key }))).map((r) => r.key), order);
console.log("ok");
