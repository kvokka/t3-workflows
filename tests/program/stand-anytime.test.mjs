// A person changes a worktree of a milestone before any step of its stand, its QA and its merge. The program waits for them, QA
// looks at no such change, and the milestone goes out without it.
import assert from "node:assert/strict";
import { test } from "node:test";
import { personal, shareOf, watchSteps } from "../support/person.mjs";
import { git } from "../support/runtime.mjs";
import { scenarios, stand, UP } from "../support/stand.mjs";

// A milestone of the platform and a member, where a person makes `change` in `where` right before the step `at`.
const milestone = async (t, where, at, [make, undo] = []) => {
  const s = stand(t, { members: ["api"] });
  const built = s.milestone(1, { qa: scenarios }, UP);
  const path = where === "platform" ? s.root : s.repos.api;
  const names = [];
  let there = false, on;
  const stop = watchSteps(names, (name) => {
    assert.ok(!there || !name.startsWith("qa-1-1/idle"), `QA began with the change of ${at}`);
    if (name !== at || there) return;
    [there, on] = [true, git(path, "branch", "--show-current")];
    make(path);
  });
  const play = async () => {
    const { choice } = await s.settle(built, await s.check(built));
    return choice;
  };
  const said = await play().catch(({ message }) => message);
  return { s, names, said, again: () => {
    there = false;
    stop();
    undo(path, on);
    s.briefs = {}; // a session that QA has to repeat
    s.restart();
    return play();
  } };
};
// A member has no settings of its own here.
const { "edits its settings": _, ...kinds } = personal;
for (const where of ["platform", "api"]) for (const [i, [what, change]] of Object.entries(kinds).entries())
  test(`a program waits for a person who ${what} in ${where === "platform" ? "the platform" : "a member"}, before whichever step of the stand`, async (t) => {
    const { names, said } = await milestone(t);
    assert.equal(said, "merge");
    // The played GitHub sees each member published in the same step as the platform.
    const steps = names.slice(0, names.indexOf(where === "platform" ? "publish-1" : "merge-1") + 1).filter((name) => !/\/(?:idle|left)$/.test(name));
    for (const at of shareOf(steps, i, Object.keys(kinds).length)) {
      const run = await milestone(t, where, at, change);
      // What fails to stop the stand says the same without the last words.
      assert.match(run.said, /, then (?:run t3 workflow resume run1|resume the run)|did not stop: `true` could not run: The folder \S+ is gone/, at);
      assert.equal(await run.again(), "merge", at);
      assert.doesNotMatch(git(`${run.s.root}.git`, "log", "--all", "--format=%s"), /personal/, at);
    }
  });
