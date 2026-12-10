// That epic.mjs and its modules (lib/epic-*.mjs) load and build the workflow, without T3: `node lib/epic.test.mjs`.
import assert from "node:assert/strict";
import "./test-runtime.mjs";

const epic = await import("../epic.mjs");

assert.ok(epic.default);
console.log("ok");
