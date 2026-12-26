// A person changes the worktree of a program before any step until its milestone is published. The run waits for them, and no
// session starts with that change. Once they have taken it back, the milestone goes out without it.
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { personal, shareOf, watchSteps } from "../support/person.mjs";
import { cleanup, placeOf, product, tried } from "../support/program.mjs";
import { git } from "../support/runtime.mjs";

after(cleanup);
// A person makes `change` in the worktree of a program right before the step `at`.
const interfered = (at, [make, undo] = []) => {
  const p = product();
  const names = [];
  let there = false, on;
  const { try: start } = T3.agent;
  T3.agent = { ...T3.agent, try: (name, options) => (assert.ok(!there, `${name} started with the change of ${at}`), start(name, options)) };
  const stop = watchSteps(names, (name) => {
    if (name !== at || there) return;
    [there, on] = [true, git(placeOf(p), "branch", "--show-current")];
    make(placeOf(p));
  });
  return { p, names, back: () => (there = false, stop(), undo(placeOf(p), on)) };
};
const walked = interfered();
await tried(walked.p);
const order = [...new Set(walked.names)];
// The played loop is no loop of its own, so nothing looks at the worktree as it starts. The moments after a session are its own.
const looked = order.slice(order.indexOf("setup") + 1, order.indexOf("publish-1") + 1).filter((name) => !/\/(?:idle|left|start)$/.test(name));
for (const [i, [what, change]] of Object.entries(personal).entries()) test(`a program waits for a person who ${what}, before whichever step`, async () => {
  for (const at of shareOf(looked, i, Object.keys(personal).length)) {
    const { p, back } = interfered(at, change);
    assert.match(await tried(p), /, then (?:run t3 workflow resume abcd1234|resume the run)/, at);
    back();
    assert.match(await tried(p), /limit of milestones/, at);
    for (const name of ["laws", "readers", "stands"]) assert.equal(p.history.journal.get(name), walked.p.history.journal.get(name), `${name} after a change before ${at}`);
    assert.doesNotMatch(git(p.origin, "log", "--all", "--format=%s"), /personal/, at);
  }
});
