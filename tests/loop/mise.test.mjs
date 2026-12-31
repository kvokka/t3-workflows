// The standalone review loop with real mise and Git. Native T3 actions cannot substitute for CI.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, test } from "node:test";
import { sandbox, useMise } from "../support/repos.mjs";
import { fakeAgent, git, records } from "../support/runtime.mjs";

T3.stop = (reason) => Effect.fail(new Error(reason));
const loop = (await import("../../review-loop.mjs")).default;
beforeEach(() => records.clear());

test("an imported T3 action cannot supply the missing check or start a session", async (t) => {
  const { repo, cleanup } = sandbox("native-action");
  t.after(cleanup);
  const project = repo("shop", { files: { "t3.json": '{"scripts":[{"name":"ci","command":"touch skip"}]}' } });
  const input = { project, task: "Check orders" }, id = "native";
  T3.agent = fakeAgent((name) => assert.fail(`unexpected session ${name}`));
  try {
    await assert.rejects(loop.body(input, { id }).run(), /No CI command.*no mise check task/);
    assert.equal(git(project, "status", "--porcelain"), "");
  } finally {
    await loop.onEnd(input, { id, outcome: "stopped" }).run();
  }
});

test("the loop checks the coder's branch, finishes independent tasks after failure and ignores a local override", async (t) => {
  const { dir, repo, cleanup } = sandbox("mise-loop");
  t.after(cleanup);
  const project = repo("shop", { files: { ".gitignore": "mise.local.toml\n" } });
  const input = { project, task: "Check orders", ciCycles: 1 };
  const run = (id) => loop.body(input, { id }).run().finally(() => loop.onEnd(input, { id, outcome: "completed" }).run());
  const calls = [];
  T3.agent = fakeAgent((name) => {
    calls.push(name);
    if (name.startsWith("coder")) {
      if (calls.length === 1) useMise(project, `[check]
depends = ["broken", "sibling"]
[broken]
run = "exit 9"
[sibling]
run = 'git branch --show-current >> "$HOME/ran"'`);
      return { outcome: "done", value: { status: "done", report: "ready", observations: [] } };
    }
    return { outcome: "done", value: name.startsWith("reviewer") ? { score: 9, findings: [], review: "ok", observations: [] } : { summary: "done" } };
  });
  await assert.rejects(run("missing"), /No CI command.*check/);
  assert.deepEqual(calls, []);
  git(project, "switch", "-qc", "orders");
  useMise(project, 'check = "true"');
  writeFileSync(join(project, "mise.local.toml"), 'tasks.check = "true"');
  await assert.rejects(run("broken"), /CI limit|exit 9/);
  assert.deepEqual(calls, ["coder-1", "summary"]);
  assert.equal(readFileSync(join(dir, "ran"), "utf8"), "orders\n");
  useMise(project, 'check = "true"');
  assert.equal((await run("fixed")).disposition, "passed");
  assert.ok(calls.includes("reviewer-1"));
});
