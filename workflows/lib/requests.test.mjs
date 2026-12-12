import assert from "node:assert/strict";
import { records } from "./test-runtime.mjs";

const entry = T3.store.entry;
T3.store.entry = (key, schema) => ({
  ...entry(key, schema),
  update: (f) => Effect.sync(() => records.set(key, f(records.has(key) ? { value: records.get(key) } : null))),
});
T3.store.transaction = (body) => body;
const { board, declare, unseen } = await import("./requests.mjs");
const ask = { id: "api", to: "server", need: "endpoint", why: "client" };
const answer = (note) => ({ from: "client", id: "api", status: "refused", note });

await declare("test", "client", [ask], [], []).run();
await declare("test", "server", [], [answer("first")], []).run();
const shown = await board("test").run();
assert.equal(unseen(shown, "client").length, 1);

// A changed answer during the coder's work is not the answer that coder received.
await declare("test", "server", [], [answer("second")], []).run();
await declare("test", "client", [ask], [], shown).run();
const changed = await board("test").run();
assert.equal(unseen(changed, "client").length, 1);
await declare("test", "client", [ask], [], changed).run();
assert.equal(unseen(await board("test").run(), "client").length, 0);
