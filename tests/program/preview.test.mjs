// A first milestone with no remote program branch. GitHub only supplies the repository URL.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import "../support/runtime.mjs";
import { sandbox } from "../support/repos.mjs";

const { dir: tmp, repo, cleanup } = sandbox("preview");
after(cleanup);
const root = repo("paint", { origin: true });
const origin = root + ".git";
const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: "pipe" }).trim();
const { settle } = await import("../../workflows/src/program/merge.mjs");
process.env.PATH = `${tmp}:${process.env.PATH}`;
writeFileSync(join(tmp, "gh"), '#!/bin/sh\ntest "$1 $2" = "repo view" && echo https://github.com/o/$(basename "$PWD")', { mode: 0o755 });
const branch = "program/paint";
const build = "milestone/paint-m1";
git("branch", branch);
git("switch", "-qc", build);
const base = git("rev-parse", "HEAD");
const preview = async (repos, decide = () => "stop") => {
  let question;
  const result = await settle({
    input: { root }, id: "paint", run: { id: "run" }, branch, n: 1, m: "m1", round: 0,
    issue: "issue", ticket: "ticket", milestone: { title: "Paint" }, shows: [], heads: [],
    stored: { branch: build, disposition: "stopped", repos },
    setup: { places: Object.fromEntries(repos.map((r) => [r.repo, r.path])) }, passed: false, fell: false,
    publish: () => Effect.succeed(""), status: () => Effect.void, end: () => Effect.succeed("stop"),
    asking: (_, spec, privateText) => Effect.sync(() => {
      question = { choices: spec.choices.map((c) => c.value), facts: spec.facts.join("\n"), privateText };
      return { value: { choice: decide(question) } };
    }),
  }).run();
  assert.equal(result, "stop");
  return question;
};
const ask = async (head, changed, dirty = false) => {
  const { choices, facts, privateText } = await preview([{ repo: "root", path: root, head }]);
  assert.deepEqual(choices, changed && !dirty ? ["merge", "drop", "stop"] : ["drop", "stop"]);
  if (dirty) {
    assert.match(privateText, /1 uncommitted paths/);
    assert.match(facts, /Preview and merge require clean worktrees/);
  }
  if (changed && !dirty) {
    const doors = join(tmp, ".t3/workflow-files/run/stand-paint-m1/1/stack-up.out");
    assert.ok(privateText.includes(doors));
    assert.equal(readFileSync(doors, "utf8"), "trial-login\n");
    assert.doesNotMatch(privateText, /trial-login/);
    assert.doesNotMatch(facts, /trial-login|stack-up.out/);
  }
  if (changed) {
    assert.ok(facts.includes(`https://github.com/o/paint/compare/${base}...${head}`));
    for (const sha of [base, head]) git("-C", origin, "cat-file", "-e", sha);
    assert.equal(git("-C", origin, "branch", "--list", branch), "");
  }
};
let repos, member, from;

test("a build without a commit of its own is offered only to drop or stop", async () => {
  writeFileSync(join(root, "t3.json"), "{");
  await ask(base, false);
});

test("a changed build is pushed for the link to its diff, and what its stand printed stays in a private file the owner is pointed to", async () => {
  writeFileSync(join(root, "t3.json"), JSON.stringify({ scripts: [
    { name: "stack-up", command: "cat login" }, { name: "stack-down", command: "true" },
  ] }));
  writeFileSync(join(root, "login"), "trial-login\n");
  git("add", ".");
  git("commit", "-qm", "test: add paint");
  await ask(git("rev-parse", "HEAD"), true);
});

test("when that private file cannot be put in its place, the owner is pointed to a copy of what the stand printed", async () => {
  const login = join(tmp, ".t3/workflow-files/run/stand-paint-m1/1/stack-up.out");
  rmSync(login);
  mkdirSync(login);
  const { privateText } = await preview([{ repo: "root", path: root, head: git("rev-parse", "HEAD") }]);
  const saved = /cat '([^']+)'/.exec(privateText)[1];
  assert.equal(readFileSync(saved, "utf8"), "trial-login\n");
  rmSync(login, { recursive: true });
});

test("an uncommitted edit in that build leaves only drop and stop, and stays in the checkout", async () => {
  writeFileSync(join(root, "unfinished"), "edit");
  await ask(git("rev-parse", "HEAD"), true, true);
  assert.match(git("status", "--porcelain"), /unfinished/);
  rmSync(join(root, "unfinished"));
});

test("the tip of a personal branch that holds all of the milestone is never pushed as a comparison, and its staged work stays as it is", async () => {
  const published = git("-C", origin, "rev-parse", build);
  git("switch", "-qc", "personal-work");
  writeFileSync(join(root, "notes"), "private");
  git("add", "notes");
  git("commit", "-qm", "private notes");
  const foreign = git("rev-parse", "HEAD");
  await assert.rejects(preview([{ repo: "root", path: root, head: foreign }]), /personal-work/);
  assert.equal(git("-C", origin, "rev-parse", build), published);
  git("switch", "-q", build);
  await assert.rejects(preview([{ repo: "root", path: root, head: published }], () => {
    git("switch", "-q", "personal-work");
    writeFileSync(join(root, "notes"), "staged");
    git("add", "notes");
    writeFileSync(join(root, "notes"), "local");
    return "drop";
  }), /personal-work/);
  assert.equal(git("show", ":notes"), "staged");
  assert.equal(readFileSync(join(root, "notes"), "utf8"), "local");
  assert.equal(git("stash", "list"), "");
  git("commit", "-qam", "local notes");
  git("switch", "-q", build);
});

test("a milestone that changes only a member publishes the root's base too, and a root that fails to publish leaves the member unpublished", async () => {
  const api = join(tmp, "o", "api");
  const remote = api + ".git";
  git("init", "--bare", "-qb", "main", remote);
  git("clone", "-q", remote, api);
  member = (...args) => git("-C", api, "-c", "user.name=t", "-c", "user.email=t@example.org", ...args);
  member("commit", "-qm", "base", "--allow-empty");
  from = member("rev-parse", "HEAD");
  member("branch", branch);
  member("switch", "-qc", build);
  writeFileSync(join(api, "work"), "task");
  member("add", ".");
  member("commit", "-qm", "work");
  const head = member("rev-parse", "HEAD");
  writeFileSync(join(root, "epic.json"), '{"repos":{"root":{"path":"."},"api":{"path":"../api"}}}');
  git("add", ".");
  git("commit", "-qm", "private base");
  const local = git("rev-parse", "HEAD");
  git("branch", "-f", branch, local);
  repos = [{ repo: "api", path: api, head }, { repo: "root", path: root, head: local }];
  const hooks = join(origin, "hooks");
  git("-C", origin, "config", "core.hooksPath", hooks);
  for (const [hook, command, error] of [
    ["pre-receive", "exit 1", /Skipped because root preview failed/],
    ["post-receive", `git update-ref refs/heads/${build} ${base}`, /api.*Diff unavailable/],
  ]) {
    const file = join(hooks, hook);
    writeFileSync(file, `#!/bin/sh\n${command}\n`, { mode: 0o755 });
    assert.match((await preview(repos)).facts, error);
    assert.equal(git("-C", remote, "branch", "--list", build), "");
    rmSync(file);
  }
  assert.ok((await preview(repos)).facts.includes(`https://github.com/o/api/compare/${from}...${head}`));
  assert.equal(git("-C", origin, "rev-parse", build), local);
  assert.equal(git("-C", remote, "rev-parse", build), head);
});

test("an edit after the question blocks the whole merge of that milestone, its first member included", async () => {
  await assert.rejects(preview(repos, ({ choices }) => {
    assert.ok(choices.includes("merge"));
    writeFileSync(join(root, "unfinished"), "keep me");
    return "merge";
  }), /1 uncommitted paths/);
  assert.equal(member("rev-parse", branch), from);
  assert.match(git("status", "--porcelain"), /unfinished/);
});
