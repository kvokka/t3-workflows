// A person changes the worktree of a program before any step until its milestone is published. The run waits for them, and no
// session starts with that change. Once they have taken it back, the milestone goes out without it.
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { disturbEach, personal } from "../support/person.mjs";
import { cleanup, placeOf, product, tried } from "../support/program.mjs";
import { git } from "../support/runtime.mjs";

after(cleanup);
const undisturbed = product();
await tried(undisturbed);

// The played loop is no loop of its own, so nothing looks at the worktree as it starts.
for (const [what, [make, undo]] of Object.entries(personal)) test(`a program waits for a person who ${what}, before each step of a milestone, which goes out once they take that back`, async () => {
  const p = product();
  let on;
  const { try: start } = T3.agent;
  T3.agent = { ...T3.agent, try: (name, options) => (assert.ok(!on, `${name} started with the change of a person`), start(name, options)) };
  const met = await disturbEach(p.history, () => tried(p), [() => {
    on = git(placeOf(p), "branch", "--show-current");
    make(placeOf(p));
  }, () => {
    undo(placeOf(p), on);
    on = undefined;
  }], ["setup", "publish-1"], /limit of milestones/, /\/(?:idle|left|start)$/);
  for (const name of ["laws", "stands", "milestone-1/checkout", "plan-files-1", "merge-1", "publish-1"]) assert.ok(met.has(name), name);
  for (const name of ["laws", "readers", "stands"]) assert.equal(p.history.journal.get(name), undisturbed.history.journal.get(name), name);
  assert.doesNotMatch(git(p.origin, "log", "--all", "--format=%s"), /personal/);
});
