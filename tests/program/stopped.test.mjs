// The server stops right after the work of a step, which has no result then, and a program goes on a minute later. Nobody was at its
// worktrees, so whatever its sessions and scripts left there is no question to a person.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { shareOf, stopAfter, watchSteps } from "../support/person.mjs";
import { cleanup, product, tried } from "../support/program.mjs";
import { stand, UP } from "../support/stand.mjs";

after(cleanup);
// `all`: one in how many of the steps, except the step `but`.
const walk = async (t, scene, end, all, but) => {
  const names = [];
  const plain = scene(), stop = watchSteps(names);
  assert.match(await plain.play(), end);
  stop();
  for (const name of shareOf([...new Set(names)].filter((name) => name !== but), 0, all)) {
    const { history, play } = scene();
    assert.match(await stopAfter(t, history, name, play).catch(({ message }) => message), end, name);
  }
};

test("a program goes on without a question after a stop at whichever step of a milestone", (t) => walk(t, () => {
  const p = product();
  return { history: p.history, play: () => tried(p).then((said) => { if (said.startsWith("stopped after")) throw new Error(said); return said; }) };
}, /limit of milestones/, 6));

const dropped = (t, make) => () => {
  const s = stand(t, { members: ["api"] });
  const at = make(s);
  // Each pass is a new one over the same journal.
  return { history: s, play: async () => (s.restart(), (await s.settle(at, await s.check(at), () => "drop")).choice) };
};
test("the drop of a milestone goes on without a question after a stop at whichever step, with what a failed session left", (t) => walk(t, dropped(t, (s) => {
  s.loops["e2e-write-1"] = () => (writeFileSync(join(s.root, "pending"), "work"), false);
  return s.milestone(1, { e2e: { write: "Check the CSV", run: { mode: "all" } } }, UP);
}), /^drop$/, 2));

// The stop of the stand takes one file away again. A new start would need clean worktrees.
test("the drop of a milestone goes on without a question after a stop at whichever step, with what its preview left", (t) => walk(t, dropped(t, (s) => {
  const at = s.milestone(1, {}, { "stack-up": 'echo up | tee "$STAND_REPO_API/up.log" >"$STAND_REPO_PLATFORM/up.log"', "stack-down": 'rm -f "$STAND_REPO_API/up.log"' });
  at.c.input.autoMerge = false;
  return at;
}), /^drop$/, 2, "stand-up-1"));
