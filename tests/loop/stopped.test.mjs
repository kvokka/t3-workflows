// The server stops right after the work of a step, which has no result then, and the loop goes on a minute later. Nobody was at the
// checkout, so whatever its sessions and scripts made, changed, or took away there is no question to a person.
import assert from "node:assert/strict";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { shareOf, stopAfter, watchSteps } from "../support/person.mjs";
import { sandbox } from "../support/repos.mjs";
import { git, records, replay } from "../support/runtime.mjs";

const { dir, repo, cleanup } = sandbox("stopped");
after(cleanup);
process.env.TMPDIR = dir;
T3.stop = (reason) => Effect.fail(new Error(`stopped: ${reason}`));
const { default: loop } = await import("../../workflows/review-loop.mjs");
const { step } = T3;
let scenes = 0;

// The first CI fails, takes a file of the coder away, and leaves two. The coders take one of these away each, edit a draft, drop it,
// and commit only at the end.
const CI = 'test -e "$HOME/tried" || { touch "$HOME/tried"; rm input; echo red >report; mkdir out; echo red >out/log; exit 1; }';
const coders = [
  (path) => ["draft", "input"].forEach((file) => writeFileSync(join(path, file), "one")),
  (path) => { writeFileSync(join(path, "draft"), "two"); rmSync(join(path, "report")); },
  (path) => rmSync(join(path, "draft")),
  (path) => rmSync(join(path, "out"), { recursive: true }),
  (path) => git(path, "commit", "--allow-empty", "-qm", "feat: work"),
];
const scene = () => {
  T3.step = step;
  records.clear();
  rmSync(join(dir, "tried"), { force: true });
  const project = repo(`shop-${++scenes}`, { files: { "t3.json": JSON.stringify({ scripts: [{ name: "ci", command: CI }] }) } });
  const id = `run-${scenes}`, history = replay();
  T3.agent = history.agent((name) => {
    const [role, n] = name.split("-");
    if (role === "coder") coders[n - 1](project);
    return { outcome: "done", thread: { threadId: name }, value: role === "reviewer" ? { score: 9, findings: [], review: "good", observations: [] }
      : role === "summary" ? { summary: "done" } : { status: n < coders.length ? "ci" : "done", report: "done", observations: [], checks: [] } };
  });
  return { history, play: () => history.run(loop.body({ project, task: "Work" }, { id })).then(({ disposition }) => disposition) };
};
const names = [], plain = scene(), stop = watchSteps(names);
assert.equal(await plain.play(), "passed");
stop();

// Several tests share these steps, for the time limit of each.
for (const nth of [0, 1, 2, 3]) test(`a loop goes on without a question after a stop at whichever step, share ${nth + 1}`, async (t) => {
  for (const name of shareOf([...new Set(names)], nth, 16)) {
    const { history, play } = scene();
    assert.equal(await stopAfter(t, history, name, play).catch(({ message }) => message), "passed", name);
  }
});
