// The server stops right after the work of a step, which has no result then, and a program goes on a minute later. Nobody was at its
// worktrees, so whatever its sessions and scripts left there is no question to a person.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { stopEach } from "../support/person.mjs";
import { cleanup, product, tried } from "../support/program.mjs";
import { stand, UP } from "../support/stand.mjs";

after(cleanup);

test("a program goes on without a question after a stop at each step of a milestone", async (t) => {
  const p = product();
  const lost = await stopEach(t, p.history, () => tried(p), /limit of milestones/);
  for (const name of ["setup", "milestone-1/left", "merge-1", "publish-1"]) assert.ok(lost.includes(name), name);
});

// The owner drops the milestone that `make` gives, whose run stops after each step except those that match `but`.
const dropped = async (t, make, but) => {
  const s = stand(t, { members: ["api"] });
  const at = make(s);
  const lost = await stopEach(t, s, async () => (s.restart(), (await s.settle(at, await s.check(at), () => "drop")).choice), /^drop$/, but);
  assert.ok(lost.includes("home-1"));
};
test("the drop of a milestone goes on without a question after a stop at each step, with what a failed session left", (t) => dropped(t, (s) => {
  s.loops["e2e-write-1"] = () => (writeFileSync(join(s.root, "pending"), "work"), false);
  return s.milestone(1, { e2e: { write: "Check the CSV", run: { mode: "all" } } }, UP);
}));

// The stop of the stand takes one file away again. A new start would need clean worktrees.
test("the drop of a milestone goes on without a question after a stop at each step, with what its preview left", (t) => dropped(t, (s) => {
  const at = s.milestone(1, {}, { "stack-up": 'echo up | tee "$STAND_REPO_API/up.log" >"$STAND_REPO_PLATFORM/up.log"', "stack-down": 'rm -f "$STAND_REPO_API/up.log"' });
  at.c.input.autoMerge = false;
  return at;
}, /^stand-up-1$/));
