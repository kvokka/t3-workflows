// What a long script prints, shown while it runs (lib/live.mjs): `node lib/live.test.mjs`.
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { join } from "node:path";
import "../support/runtime.mjs";
import { sandbox } from "../support/repos.mjs";

const returns = { returns: Schema.Json };
const steps = new Map([["e2e/out-1", "of the time before the restart"]]); // the run's journal
T3.step = (name, _options, body) => Effect.promise(async () => {
  if (!steps.has(name)) steps.set(name, await body.exit());
  return steps.get(name);
});
const { live } = await import("../../workflows/src/engine/live.mjs");
const { runScript } = await import("../../workflows/src/engine/shell.mjs");
const { dir: cwd, cleanup } = sandbox("live");
after(cleanup);
const shown = () => [...steps].filter(([name]) => name.startsWith("e2e/out-")).map(([, text]) => text);

test("whole lines are shown once, from both streams, and none of the text a step of the journal already holds in its place", async () => {
  const script = `printf '\\033[32mok\\033[0m a\\nha'; echo log >&2; sleep 0.5; printf 'lf é\\n'; sleep 0.5`;
  const ran = await live("e2e", returns, (prints) => runScript(script, cwd, { prints: (...files) => files.forEach(prints) }), 100).run();
  assert.equal(ran.code, 0);
  assert.equal(ran.stdout, "\x1b[32mok\x1b[0m a\nhalf é\n");
  assert.deepEqual(shown().join("\n").split("\n"), ["of the time before the restart", "ok a", "log", "half é"]);
});

test("a log that stays is shown to its end, also of a script that ends before the first look, and a long one by its end", async () => {
  const log = join(cwd, "ci.log");
  await live("ci", returns, (prints) => runScript(`head -c 300000 /dev/zero | tr '\\0' x; echo; printf 'all passed'`, cwd, { log, prints })).run();
  assert.match(steps.get("ci/out-1"), /^…\nx{7000,}\nall passed$/);
  assert.ok(!steps.has("ci/out-2"));
});

test("a script that fails to run ends the looks too", async () => {
  await assert.rejects(live("broken", returns, () => Effect.fail(new Error("no script")), 100).run(), /no script/);
});
