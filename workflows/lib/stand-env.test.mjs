import assert from "node:assert/strict";

globalThis.Schema = new Proxy(function () {}, { get: () => Schema, apply: () => Schema });
globalThis.Effect = { promise: (run) => run() };
const { onStand } = await import("./shell.mjs");

process.env.SERVER_ONLY = "server";
const stand = { cwd: process.cwd(), env: { GITHUB_TOKEN: "stand-test-value" } };
const command = 'test -n "$GITHUB_TOKEN" && test -z "${SERVER_ONLY+x}" && exit 3';
const { code, out, stdout } = await onStand(stand, command);
assert.equal(code, 3);
assert.equal(stdout, "");
assert.ok(!out.includes(stand.env.GITHUB_TOKEN));
assert.ok(!out.includes(command));
