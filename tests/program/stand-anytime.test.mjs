// A person changes a worktree of a milestone before any step of its stand, its QA and its merge. The program waits for them, QA
// looks at no such change, and the milestone goes out without it.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { disturbEach, personal } from "../support/person.mjs";
import { git } from "../support/runtime.mjs";
import { scenarios, stand } from "../support/stand.mjs";

const { "edits its settings": settings, ...common } = personal;
const kinds = { platform: { ...common, "edits its settings": settings }, api: common }; // the platform defines the stand
for (const where of ["platform", "api"]) for (const [what, [make, undo]] of Object.entries(kinds[where]))
  test(`a program waits for a person who ${what} in ${where === "platform" ? "the platform" : "a member"}, before each step of the stand, and merges once they take that back`, async (t) => {
    const s = stand(t, { members: ["api"] });
    const built = s.milestone(1, { qa: scenarios }, {
      "stand:up": 'echo up >> "$HOME/committed"', "stand:down": 'echo down >> "$HOME/committed"',
    });
    const path = where === "platform" ? s.root : s.repos.api;
    let on;
    const { try: start } = T3.agent;
    T3.agent = { ...T3.agent, try: (name, options) => (assert.ok(!on, `${name} started with the change of a person`), start(name, options)) };
    const met = await disturbEach(s, async () => {
      s.briefs = {}; // a session that QA has to repeat
      s.restart();
      return (await s.settle(built, await s.check(built))).choice;
    }, [() => {
      on = git(path, "branch", "--show-current");
      make(path);
    }, () => {
      undo(path, on);
      on = undefined;
      // The played GitHub sees each member published in the same step as the platform.
    }], ["stack-1-1", where === "platform" ? "publish-1" : "merge-1"], /^merge$/);
    for (const name of ["stand-up-1-1", "qa-start-1-1", "qa-1-1/checkout", "merge-1"]) assert.ok(met.has(name), name);
    assert.equal(readFileSync(join(s.dir, "committed"), "utf8"), "up\ndown\n");
    assert.doesNotMatch(git(`${s.root}.git`, "log", "--all", "--format=%s"), /personal/);
  });
