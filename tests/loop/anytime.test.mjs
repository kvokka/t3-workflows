// A person changes the checkout of a loop before any of its steps. The run waits for them, and no coder starts with that change.
// Once they have taken it back, the loop passes. The first moments after a session count as that session's.
import assert from "node:assert/strict";
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { disturbEach, personal } from "../support/person.mjs";
import { GATE, sandbox } from "../support/repos.mjs";
import { git, records, replay } from "../support/runtime.mjs";

const { dir, repo, cleanup } = sandbox("anytime");
after(cleanup);
process.env.TMPDIR = dir;
T3.stop = (reason) => Effect.fail(new Error(`stopped: ${reason}`));
const { default: loop } = await import("../../workflows/review-loop.mjs");
const { step } = T3;
let scenes = 0;

// The first coder leaves its work uncommitted, asks for CI and a check, and the second one commits it.
const draft = (path) => join(path, "draft");
const lost = {
  "takes work of a coder away": [(path) => rmSync(draft(path)), (path) => writeFileSync(draft(path), "work")],
  "edits work of a coder": [(path) => writeFileSync(draft(path), "mine"), (path) => writeFileSync(draft(path), "work")],
};
const scene = () => {
  T3.step = step;
  records.clear();
  const project = repo(`shop-${++scenes}`, { files: { "t3.json": GATE } });
  const id = `run-${scenes}`, history = replay();
  const s = { history, project, there: false };
  T3.agent = history.agent((name) => {
    assert.ok(!s.there || name.startsWith("reviewer"), `${name} started with the change of a person`);
    if (name === "coder-1") writeFileSync(draft(project), "work");
    if (name === "coder-2") {
      git(project, "add", ".");
      git(project, "commit", "-qm", "feat: work");
    }
    return { outcome: "done", thread: { threadId: name }, value: name.startsWith("reviewer") ? { score: 9, findings: [], review: "good", observations: [] }
      : name === "summary" ? { summary: "done" }
      : { status: "done", report: "done", observations: [], ...(name === "coder-1" && { status: "ci", checks: [{ command: "true", why: "try" }] }) } };
  });
  s.play = () => history.run(loop.body({ project, task: "Work" }, { id })).then(({ disposition }) => disposition);
  // What the run read of the project.
  s.kept = () => ["ci-command", "budgets", "laws", "readers", "gate-1", "gate-2"].map((name) => history.journal.get(name));
  s.end = () => loop.onEnd({ project, task: "Work" }, { id, outcome: "completed" }).run();
  return s;
};
const undisturbed = scene();
assert.equal(await undisturbed.play(), "passed");
await undisturbed.end();

for (const [changes, steps, met] of [[personal, ["setup", "result"], ["ci-command", "coder-1/checkout", "ci-1", "check-1-1", "gate-2", "reviewer-2/checkout", "result"]],
  [lost, ["coder-1/left", "coder-2/checkout"], ["keep-coder-1", "ci-1", "ready-1", "coder-2/checkout"]]]) for (const [what, [make, undo]] of Object.entries(changes))
  test(`a loop waits for a person who ${what}, before each of its steps, and passes once they take that back`, async () => {
    const s = scene();
    const { project } = s;
    const seen = await disturbEach(s.history, s.play, [() => { make(project); s.there = true; }, () => { undo(project, "main"); s.there = false; }], steps, /^passed$/);
    for (const name of met) assert.ok(seen.has(name), name);
    assert.deepEqual(s.kept(), undisturbed.kept());
    assert.equal(existsSync(draft(project)), true);
    await s.end();
  });
