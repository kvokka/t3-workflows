// What the owner gets to see of a milestone they decide on: the diff on GitHub, a stand to look at, and only the choices
// its checkouts allow.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { test } from "node:test";
import { commands, git } from "../support/runtime.mjs";
import { PROGRAM, stand, UP } from "../support/stand.mjs";

const { runFiles } = await import("../../workflows/src/engine/files.mjs");

// Milestone 1, whose build stopped with the work its checkouts hold. `ask(decide)` settles it: `decide` answers for the
// owner, and the result is what they were shown.
const stopped = (t, options, scripts) => {
  const s = stand(t, options);
  const base = s.merged();
  const at = s.milestone(1, {}, scripts);
  const { branch, repos } = at.stored;
  const origin = `${s.root}.git`;
  // The program's branch is only here until its first merge.
  git(origin, "update-ref", "-d", `refs/heads/${PROGRAM}`);
  s.hub.on = (args, go, { cwd }) => args[0] === "repo" ? `https://github.com/o/${basename(cwd)}` : go();
  const ask = async (decide = () => "stop") => {
    let shown;
    const end = { stored: { ...at.stored, disposition: "stopped" }, shown: null, failed: false, blocked: null, next: { changes: [] } };
    const { choice } = await s.settle(at, end, (spec, _, details) => {
      shown = { choices: spec.choices.map((c) => c.value), facts: spec.facts.join("\n"), details };
      return decide(shown);
    });
    assert.equal(choice, "stop");
    return shown;
  };
  const assertDiff = ({ facts }) => {
    const [{ head }] = repos;
    assert.ok(facts.includes(`https://github.com/o/shop/compare/${base}...${head}`));
    for (const commit of [base, head]) git(origin, "cat-file", "-e", commit);
    assert.equal(git(origin, "branch", "--list", PROGRAM), "");
  };
  return { s, base, branch, repos, origin, ask, assertDiff };
};
const LOGIN = { ...UP, "stack-up": "echo trial-login" };
const printed = (s) => join(s.dir, ".t3/workflow-files/run1/stand-p-m1/1/stack-up.out");

test("a build without a commit of its own is offered only to drop or stop", async (t) => {
  const { s, ask, origin, branch } = stopped(t);
  s.git("branch", "-f", PROGRAM, "HEAD");
  writeFileSync(join(s.root, "t3.json"), "{");
  const { choices, facts } = await ask();
  assert.deepEqual(choices, ["drop", "stop"]);
  assert.match(facts, /No stand was started/);
  assert.equal(git(origin, "branch", "--list", branch), "");
});

test("a changed build is pushed for the link to its diff, and what its stand printed stays in a private file the owner is pointed to", async (t) => {
  const { s, ask, assertDiff } = stopped(t, {}, LOGIN);
  const shown = await ask();
  assert.deepEqual(shown.choices, ["merge", "drop", "stop"]);
  assertDiff(shown);
  assert.ok(shown.details.includes(`cat '${printed(s)}'`));
  assert.equal(readFileSync(printed(s), "utf8"), "trial-login\n");
  assert.doesNotMatch(shown.details, /trial-login/);
  assert.doesNotMatch(shown.facts, /trial-login|stack-up\.out/);
});

test("when that private file cannot be put in its place, the owner is pointed to a copy of what the stand printed", async (t) => {
  const { s, ask } = stopped(t, {}, LOGIN);
  mkdirSync(printed(s), { recursive: true });
  const { details } = await ask();
  assert.equal(readFileSync(/cat '([^']+)'/.exec(details)[1], "utf8"), "trial-login\n");
});

test("an uncommitted edit in a build leaves only drop and stop, and stays in the checkout", async (t) => {
  const { s, ask, assertDiff } = stopped(t, {}, LOGIN);
  writeFileSync(join(s.root, "unfinished"), "edit");
  const shown = await ask();
  assert.deepEqual(shown.choices, ["drop", "stop"]);
  assert.match(shown.details, /1 uncommitted paths/);
  assert.match(shown.facts, /Preview and merge require clean worktrees/);
  assertDiff(shown);
  assert.match(s.git("status", "--porcelain"), /unfinished/);
});

test("the tip of a personal branch that holds all of the milestone is never pushed as its diff", async (t) => {
  const { s, repos, branch, origin, ask } = stopped(t);
  s.git("switch", "-qc", "personal-work");
  repos[0].head = s.commit("notes", "private");
  await assert.rejects(ask(), /personal-work/);
  assert.equal(git(origin, "branch", "--list", branch), "");
});

test("a personal branch checked out during the question stops the drop, and its staged work stays as it is", async (t) => {
  const { s, ask } = stopped(t);
  await assert.rejects(ask(() => {
    s.git("switch", "-qc", "personal-work");
    writeFileSync(join(s.root, "notes"), "staged");
    s.git("add", "notes");
    writeFileSync(join(s.root, "notes"), "local");
    return "drop";
  }), /personal-work/);
  assert.equal(s.git("show", ":notes"), "staged");
  assert.equal(readFileSync(join(s.root, "notes"), "utf8"), "local");
  assert.equal(s.git("stash", "list"), "");
});

test("a worktree that somebody put at the place of the program's during the question stays as it is, whatever the owner decides", async (t) => {
  for (const choice of ["drop", "merge"]) {
    const { s, ask, branch } = stopped(t);
    await assert.rejects(ask(() => {
      // A new worktree has the branch and the commit, and lacks the word of who made it.
      rmSync(join(s.root, ".git/t3-workflow"));
      if (choice === "drop") writeFileSync(join(s.root, "notes"), "private");
      return choice;
    }), /was not created by program\/p, so nothing in it changes/);
    assert.deepEqual([s.git("branch", "--show-current"), s.git("stash", "list")], [branch, ""]);
    if (choice === "drop") assert.equal(readFileSync(join(s.root, "notes"), "utf8"), "private");
  }
});

// A milestone that changes only the member `api`, on a commit of the platform that is not on GitHub yet.
const member = (t) => {
  const stage = stopped(t, { members: ["api"] });
  const { s, repos } = stage;
  const { api } = s.repos;
  const from = git(api, "rev-parse", "HEAD");
  s.git("branch", "-f", PROGRAM, "HEAD");
  writeFileSync(join(api, "work"), "task");
  git(api, "add", ".");
  git(api, "commit", "-qm", "work");
  repos[1].head = git(api, "rev-parse", "HEAD");
  repos.reverse();
  return { ...stage, api, from };
};

test("a milestone that changes only a member publishes the platform's base too", async (t) => {
  const { ask, api, from, repos, branch, origin } = member(t);
  const [{ head }, platform] = repos;
  const { facts } = await ask();
  assert.ok(facts.includes(`https://github.com/o/api/compare/${from}...${head}`));
  assert.doesNotMatch(facts, /o\/shop\/compare/);
  assert.equal(git(origin, "rev-parse", branch), platform.head);
  assert.equal(git(`${api}.git`, "rev-parse", branch), head);
});

for (const [hook, command, error] of [
  ["pre-receive", () => "exit 1", /`platform`: Diff unavailable[^]*`api`: Skipped because the platform's preview failed/],
  ["post-receive", (branch, base) => `git update-ref refs/heads/${branch} ${base}`, /`api`: Diff unavailable/],
]) {
  test(`a platform whose push fails at ${hook} leaves the member unpublished`, async (t) => {
    const { ask, api, base, branch, origin } = member(t);
    const hooks = join(origin, "hooks");
    mkdirSync(hooks, { recursive: true });
    git(origin, "config", "core.hooksPath", hooks);
    writeFileSync(join(hooks, hook), `#!/bin/sh\n${command(branch, base)}\n`, { mode: 0o755 });
    assert.match((await ask()).facts, error);
    assert.equal(git(`${api}.git`, "branch", "--list", branch), "");
  });
}

test("an edit after the question blocks the whole merge of the milestone, its first member included", async (t) => {
  const { s, ask, api, from } = member(t);
  await assert.rejects(ask(({ choices }) => {
    assert.ok(choices.includes("merge"));
    writeFileSync(join(s.root, "unfinished"), "keep me");
    return "merge";
  }), /1 uncommitted paths/);
  assert.equal(git(api, "rev-parse", PROGRAM), from);
  assert.match(s.git("status", "--porcelain"), /unfinished/);
});

test("a worktree that took the place of the program's pauses it before anything is published or asked", async (t) => {
  const { s, ask, origin, branch } = stopped(t, {}, LOGIN);
  rmSync(join(s.root, ".git/t3-workflow"));
  await assert.rejects(ask(), /was not created by program\/p/);
  assert.equal(git(origin, "branch", "--list", branch), "");
});

test("a file that a person writes during the question about a milestone waits for them, and goes into no stash of the build", async (t) => {
  const s = stand(t);
  const at = s.milestone(1, {});
  const end = { stored: { ...at.stored, disposition: "stopped" }, shown: null, failed: false, blocked: null, next: { changes: [] } };
  const notes = join(s.root, "notes");
  await assert.rejects(s.settle(at, end, () => {
    writeFileSync(notes, "private");
    return "drop";
  }), /with 1 uncommitted paths\. Move your work away, then run t3 workflow resume/);
  assert.deepEqual([s.git("stash", "list"), readFileSync(notes, "utf8")], ["", "private"]);
});

test("a drop also shelves what the start of the preview left in the worktree, unless its stop took that away", async (t) => {
  for (const [down, stash] of [["true", "started"], ['rm "$STAND_REPO_API/preview.log"', null]]) {
    const s = stand(t, { members: ["api"] });
    const at = s.milestone(1, {}, { "stack-up": 'echo started > "$STAND_REPO_API/preview.log"', "stack-down": down });
    at.c.input.autoMerge = false;
    const { choice } = await s.settle(at, await s.check(at), () => "drop");
    assert.equal(choice, "drop");
    assert.equal(git(s.repos.api, "branch", "--show-current"), PROGRAM);
    assert.equal(git(s.repos.api, "stash", "list") && git(s.repos.api, "show", "stash@{0}^3:preview.log"), stash ?? "");
  }
});

test("a file that a person writes long after the start of the preview, before the run looks, waits for them", async (t) => {
  const s = stand(t);
  const at = s.milestone(1, {}, UP);
  at.c.input.autoMerge = false;
  const ended = join(runFiles("run1"), "stand-p-m1/1/stack-up.ended");
  commands.on = (file, args) => {
    if (file !== "git" || !args.includes("--porcelain=v2") || !existsSync(ended)) return;
    commands.on = null;
    const then = new Date(Date.now() - 6000);
    utimesSync(ended, then, then);
    writeFileSync(join(s.root, "notes"), "mine");
  };
  const drop = async () => (s.restart(), (await s.settle(at, await s.check(at), () => "drop")).choice);
  await assert.rejects(drop(), /^Error: A script in \S+ ended at \S+, and notes there is newer\. Move your work away, then run t3 workflow resume run1$/);
  rmSync(join(s.root, "notes"));
  assert.equal(await drop(), "drop");
  assert.equal(s.git("stash", "list"), "");
});
