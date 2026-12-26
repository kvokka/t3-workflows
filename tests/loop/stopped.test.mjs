// The server stops right after the work of a step, which has no result then, and the loop goes on a minute later. Nobody was at the
// checkout, so whatever its sessions and scripts made, changed, or took away there is no question to a person.
import assert from "node:assert/strict";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { stopEach } from "../support/person.mjs";
import { sandbox } from "../support/repos.mjs";
import { git, replay } from "../support/runtime.mjs";

const { dir, repo, cleanup } = sandbox("stopped");
after(cleanup);
process.env.TMPDIR = dir;
T3.stop = (reason) => Effect.fail(new Error(`stopped: ${reason}`));
const { default: loop } = await import("../../workflows/review-loop.mjs");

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

test("a loop goes on without a question after a stop at each step", async (t) => {
  const project = repo("shop", { files: { "t3.json": JSON.stringify({ scripts: [{ name: "ci", command: CI }] }) } });
  const history = replay();
  T3.agent = history.agent((name) => {
    const [role, n] = name.split("-");
    if (role === "coder") coders[n - 1](project);
    return { outcome: "done", thread: { threadId: name }, value: role === "reviewer" ? { score: 9, findings: [], review: "good", observations: [] }
      : role === "summary" ? { summary: "done" } : { status: n < coders.length ? "ci" : "done", report: "done", observations: [], checks: [] } };
  });
  const lost = await stopEach(t, history, () => history.run(loop.body({ project, task: "Work" }, { id: "stopped" })).then(({ disposition }) => disposition), /^passed$/);
  for (const name of ["setup", "ci-1", "coder-2/left", "coder-5/left", "ready-5", "result"]) assert.ok(lost.includes(name), name);
});
