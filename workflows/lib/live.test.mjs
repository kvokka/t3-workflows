// What a long script prints, shown while it runs (lib/live.mjs): `node lib/live.test.mjs`.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import "./test-runtime.mjs";

const steps = new Map([["e2e/out-1", "of the time before the restart"]]); // the run's journal
T3.step = (name, _options, body) => Effect.promise(async () => {
  if (!steps.has(name)) steps.set(name, await body.run());
  return steps.get(name);
});
const { live } = await import("./live.mjs");
const { runScript } = await import("./shell.mjs");
const cwd = mkdtempSync(join(tmpdir(), "live-"));
const shown = () => [...steps].filter(([name]) => name.startsWith("e2e/out-")).map(([, text]) => text);
try {
  // Whole lines, each once, from both streams, and none of the text a step of the journal already holds in its place.
  const script = `printf '\\033[32mok\\033[0m a\\nha'; echo log >&2; sleep 0.5; printf 'lf é\\n'; sleep 0.5`;
  const { code } = await live("e2e", {}, (prints) => runScript(script, cwd, { prints: (...files) => files.forEach(prints) }), 100).run();
  assert.equal(code, 0);
  assert.equal(steps.get("e2e").stdout, "\x1b[32mok\x1b[0m a\nhalf é\n");
  assert.deepEqual(shown().join("\n").split("\n"), ["of the time before the restart", "ok a", "log", "half é"]);

  // A script that fails to run ends the looks too.
  await assert.rejects(live("broken", {}, () => Effect.fail(new Error("no script")), 100).run(), /no script/);
} finally {
  rmSync(cwd, { recursive: true });
}
