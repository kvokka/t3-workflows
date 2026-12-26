// A person changes the checkout of a loop before any of its steps. The run waits for them, and no coder starts with that change.
// Once they have taken it back, the loop passes. The first moments after a session count as that session's.
import assert from "node:assert/strict";
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { personal, shareOf, watchSteps } from "../support/person.mjs";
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
// A loop in which a person makes `change` right before the step `at`. `act()` is that change alone.
const scene = (at, [make, undo] = []) => {
  T3.step = step;
  records.clear();
  const project = repo(`shop-${++scenes}`, { files: { "t3.json": GATE } });
  const id = `run-${scenes}`, names = [], history = replay();
  let there = false;
  T3.agent = history.agent((name) => {
    assert.ok(!there || name.startsWith("reviewer"), `${name} started with the change of ${at}`);
    if (name === "coder-1") writeFileSync(draft(project), "work");
    if (name === "coder-2") {
      git(project, "add", ".");
      git(project, "commit", "-qm", "feat: work");
    }
    return { outcome: "done", thread: { threadId: name }, value: name.startsWith("reviewer") ? { score: 9, findings: [], review: "good", observations: [] }
      : name === "summary" ? { summary: "done" }
      : { status: "done", report: "done", observations: [], ...(name === "coder-1" && { status: "ci", checks: [{ command: "true", why: "try" }] }) } };
  });
  const stop = watchSteps(names, (name) => {
    if (name !== at || there) return;
    there = true;
    make(project);
  });
  const play = () => history.run(loop.body({ project, task: "Work" }, { id })).then(({ disposition }) => disposition, ({ message }) => message);
  // What the run read of the project.
  const kept = () => ["ci-command", "budgets", "laws", "readers", "gate-1", "gate-2"].map((name) => history.journal.get(name));
  return { names, play, project, kept, end: () => loop.onEnd({ project, task: "Work" }, { id, outcome: "completed" }).run(), back: () => {
    there = false;
    stop();
    undo(project, "main");
  } };
};
const plain = scene();
assert.equal(await plain.play(), "passed");
await plain.end();
// From the end of the setup to the result, without the moments that count as the session's.
const order = [...new Set(plain.names)];
const all = order.slice(order.indexOf("setup") + 1, order.indexOf("result") + 1).filter((name) => !/\/(?:idle|left)$/.test(name));
const drafted = all.slice(all.indexOf("coder-1/laws-after"), all.indexOf("coder-2/laws-after"));

const holds = async (what, change, steps) => {
  for (const at of steps) {
    const { play, back, end, project, kept } = scene(at, change);
    const said = await play();
    assert.match(said, /, then (?:run t3 workflow resume run-\d+|resume the run)/, `${what} before ${at}`);
    back();
    assert.equal(await play(), "passed", `${what} before ${at}, and takes it back`);
    assert.deepEqual(kept(), plain.kept(), `${what} before ${at}, which is nothing the run keeps`);
    assert.equal(existsSync(draft(project)), true);
    await end();
  }
};
for (const [changes, steps] of [[personal, all], [lost, drafted]]) for (const [i, [what, change]] of Object.entries(changes).entries())
  test(`a loop waits for a person who ${what}, before whichever step`, () => holds(what, change, shareOf(steps, i, Object.keys(changes).length)));
