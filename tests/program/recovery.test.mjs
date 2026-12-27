// What a program goes on from after a run that ended midway. That is the commits of its repositories by the records on
// its issue, the map they are read from, and the checkouts and branches the run before left.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { fakeGitHub } from "../support/github.mjs";
import { startedBy } from "../support/records.mjs";
import { GATE, mapOf, sandbox, submoduleGone } from "../support/repos.mjs";
import { commands, fakeStep, git, records } from "../support/runtime.mjs";

const { default: program } = await import("../../workflows/program.mjs");
const { begunBy } = await import("../../workflows/src/commands/resume.mjs");
const { basePair, basesFrom, selectProjects } = await import("../../workflows/src/program/bases.mjs");
const { buildOf } = await import("../../workflows/src/program/build.mjs");
const { settle } = await import("../../workflows/src/program/merge.mjs");
const { home, setupOf } = await import("../../workflows/src/program/places.mjs");
const { syncProgram } = await import("../../workflows/src/program/publish.mjs");
const { resumeOf } = await import("../../workflows/src/program/resume.mjs");
const { tree } = await import("../../workflows/src/git/tree.mjs");
const { freeIn } = await import("../../workflows/src/runs/ownership.mjs");
const { noted } = await import("../../workflows/src/runs/words.mjs");
const { settingsFrom } = await import("../../workflows/src/settings/file.mjs");

const settings = settingsFrom("", "settings.toml");
const issue = "https://github.com/o/store/issues/1", ticket = "https://github.com/o/store/issues/2";
const folders = [];
after(() => folders.forEach((cleanup) => cleanup()));
const { step } = T3;
T3.runs = () => Effect.succeed([]);
const MAP = "engineering/platform.toml";
const commit = (path, file, text) => {
  writeFileSync(join(path, file), text);
  git(path, "add", file);
  git(path, "commit", "-qm", "work");
  return git(path, "rev-parse", "HEAD");
};
// The repository `store` with the members `names`, each with an origin, and GitHub with the program's issue on it.
const store = (...names) => {
  records.clear();
  T3.step = step;
  const { dir, repo, cleanup } = sandbox("recovery");
  folders.push(cleanup);
  const files = { "t3.json": GATE };
  const members = Object.fromEntries(names.map((name) => [name, repo(name, { files, origin: true })]));
  const project = repo("store", { files: { ...files, [MAP]: mapOf(...names) }, origin: true });
  const hub = fakeGitHub("https://github.com/o/store");
  hub.issue(issue);
  return { dir, repo, project, hub, ...members };
};

// The build of the first milestone is cancelled as its loop starts.
const interrupted = async () => {
  const s = store();
  s.hub.issue(ticket, { title: "Buy", body: "<!-- t3 program local m1 -->", viewerDidAuthor: true, parent: issue });
  s.branch = "program/local";
  const setup = await setupOf(s.project, s.branch, "main", "parent", undefined, issue).run();
  const input = { project: s.project, program: "local", goal: "Buy" };
  T3.step = fakeStep((name, _, body) => name === "loop-1/start" ? Effect.fail(new Error("cancelled")) : body);
  const build = buildOf({ input, settings, setup, branch: s.branch, run: { id: "parent" }, id: "local", m: "m1", n: 1, issue, ticket,
    milestone: { title: "Buy", task: "Buy", heads: setup.planning }, prompts: { task: "{{task}}" } });
  Object.assign(s, { setup, worktree: setup.worktree, build: () => build("").run() });
  await assert.rejects(s.build(), /cancelled/);
  assert.equal(git(s.worktree, "branch", "--show-current"), "milestone/local-m1");
  assert.ok(!records.has("children/review-loop/local/m1"));
  s.cancel = () => {
    commands.runs.parent = { run: { status: "cancelled", endedAt: "now" }, steps: [{ name: "onEnd", status: "completed" }] };
    return program.onEnd(input, { id: "parent", outcome: "cancelled" }).run();
  };
  return s;
};

test("a build cancelled as its loop starts, started again, takes in a new plan only at the planned commit and never on a branch a hook switched to", async () => {
  const { dir, setup, worktree, branch, build } = await interrupted();
  const previous = git(worktree, "rev-parse", "HEAD");
  git(worktree, "branch", "personal-work");
  git(worktree, "switch", "-q", branch);
  git(worktree, "commit", "--allow-empty", "-qm", "new plan");
  await assert.rejects(build(), /Expected program\/local at the planned commit/);
  setup.planning.platform = git(worktree, "rev-parse", "HEAD");
  git(worktree, "config", "core.hooksPath", dir);
  const hook = join(dir, "post-checkout");
  writeFileSync(hook, "#!/bin/sh\ngit symbolic-ref HEAD refs/heads/personal-work\n", { mode: 0o755 });
  await assert.rejects(build(), /Expected a clean milestone.*personal-work/);
  assert.equal(git(worktree, "rev-parse", "personal-work"), previous);
  rmSync(hook);
  git(worktree, "switch", "-q", "milestone/local-m1");
  await assert.rejects(build(), /cancelled/);
  assert.equal(git(worktree, "rev-parse", "HEAD"), setup.planning.platform);
});

test("a build that takes in a new plan leaves a file that Git ignores where the plan has one, and goes on once that has moved", async () => {
  const { setup, worktree, branch, build } = await interrupted();
  git(worktree, "commit", "--allow-empty", "-qm", "feat: begun");
  git(worktree, "switch", "-q", branch);
  setup.planning.platform = commit(worktree, "notes", "plan");
  git(worktree, "switch", "-q", "milestone/local-m1");
  const notes = join(worktree, "notes");
  writeFileSync(git(worktree, "rev-parse", "--path-format=absolute", "--git-path", "info/exclude"), "notes\n");
  writeFileSync(notes, "mine");
  await assert.rejects(build(), /Git would write over notes in \S+, and has no copy of it\. Move it away, then resume the run/);
  assert.equal(readFileSync(notes, "utf8"), "mine");
  renameSync(notes, `${notes}.mine`);
  writeFileSync(git(worktree, "rev-parse", "--path-format=absolute", "--git-path", "info/exclude"), "notes.mine\n");
  await assert.rejects(build(), /cancelled/);
  assert.deepEqual([readFileSync(notes, "utf8"), readFileSync(`${notes}.mine`, "utf8")], ["plan", "mine"]);
});

test("a build starts in the program's own worktree alone, and leaves one that somebody put in its place on its branch", async () => {
  const { setup, worktree, branch, build } = await interrupted();
  git(worktree, "switch", "-q", branch);
  rmSync(join(git(worktree, "rev-parse", "--absolute-git-dir"), "t3-workflow"));
  assert.equal(setup.worktree, worktree);
  await assert.rejects(build(), /was not created by program\/local, so nothing in it changes/);
  assert.equal(git(worktree, "branch", "--show-current"), branch);
});

test("after a cancel the next run takes the checkout back from the milestone's branch alone, and stashes what was uncommitted", async () => {
  const { project, worktree, branch, cancel } = await interrupted();
  await cancel();
  const resume = await resumeOf("local", branch, project, "main", issue, [], "next").run();
  assert.deepEqual([resume.milestone, resume.attempt], [1, 2]);
  const recover = () => setupOf(project, branch, "main", "next", resume, issue).run();
  git(worktree, "switch", "-qc", "milestone/local-m1-2");
  writeFileSync(join(worktree, "pending"), "uncommitted");
  await assert.rejects(recover(), /Unexpected branch/);
  assert.ok(existsSync(join(worktree, "pending")));
  git(worktree, "switch", "-q", "milestone/local-m1");
  assert.match((await recover()).left.repos.platform, /stash/);
  assert.equal(git(worktree, "branch", "--show-current"), branch);
});

test("a run to which somebody gave the key of a milestone's build is no attempt at it: its number and its branch are not taken over", async (t) => {
  const { hub, project } = store();
  hub.issue(ticket, { title: "Buy", body: "<!-- t3 program local m1 -->", viewerDidAuthor: true, parent: issue });
  const own = { id: "99999999aa", workflow: "epic", key: "local/m1.7", status: "completed", endedAt: "then" };
  t.after(() => { T3.runs = () => Effect.succeed([]); });
  T3.runs = ({ workflow }) => Effect.succeed(workflow === "epic" ? [own] : []);
  const resume = () => resumeOf("local", "program/local", project, "main", issue, [], "next").run();
  const apart = await resume();
  assert.deepEqual([apart.attempt, apart.builds.some(({ id }) => id === own.id), apart.report.includes(own.id)], [2, false, false]);
  startedBy("parent", own);
  const known = await resume();
  assert.deepEqual([known.attempt, known.builds[0].id], [8, own.id]);
});

test("a checkout that is away keeps the only copy of its staged edit through the recovery of a program and of a command", async () => {
  const { dir, project } = store("api");
  const neighbour = join(dir, "o", "neighbour");
  git(project, "worktree", "add", "-qb", "personal", neighbour);
  const index = join(git(neighbour, "rev-parse", "--absolute-git-dir"), "index");
  writeFileSync(join(neighbour, "draft"), "staged");
  git(neighbour, "add", "draft");
  writeFileSync(join(neighbour, "draft"), "working");
  const staged = readFileSync(index);
  renameSync(neighbour, neighbour + ".away");
  await resumeOf("multi", "program/multi", project, "main", issue, [], "owner").run();
  assert.deepEqual(readFileSync(index), staged);
  await begunBy(project, ["abc"], "owner").run();
  assert.deepEqual(readFileSync(index), staged);
  renameSync(neighbour + ".away", neighbour);
  assert.equal(git(neighbour, "show", ":draft"), "staged");
  assert.equal(readFileSync(join(neighbour, "draft"), "utf8"), "working");
});

test("a milestone that drops, renames or moves a member in the map goes to the owner, who can drop it, before a worktree is switched, and one that adds a member goes on", async () => {
  const { dir, repo, project, api } = store("api");
  const web = repo("web", { files: { "t3.json": GATE }, origin: true });
  const branch = "program/multi";
  const resume = (id = "owner") => resumeOf("multi", branch, project, "main", issue, [], id).run();
  const setup = await setupOf(project, branch, "main", "owner", undefined, issue).run();
  const { places } = setup;
  for (const path of Object.values(places)) git(path, "switch", "-qc", "epic/build");
  const map = (text) => commit(places.platform, MAP, text);
  let asked;
  const build = (text) => {
    const repos = [{ repo: "api", path: api, head: git(places.api, "rev-parse", "HEAD") }, { repo: "platform", path: project, head: map(text) }];
    return settle({ input: { project }, settings, setup, id: "multi", n: 1, m: "m1", branch, run: { id: "owner" }, issue, ticket,
      milestone: { title: "Ship" }, stored: { branch: "epic/build", repos }, passed: true, fell: false, outcome: "passed", round: 0, shows: [], heads: [],
      endIfClosed: () => Effect.void, publish: () => Effect.succeed(""), status: () => Effect.void, end: (reason) => Effect.succeed({ choice: "stop", reason }),
      unready: () => Effect.succeed([]), asking: (_, { choices }, details) => Effect.sync(() => { asked = [choices.map(({ value }) => value), details]; return { value: { choice: "merge" } }; }) }).run();
  };
  const moved = (name) => mapOf("api").replace('"o/api"', `"o/${name}"`);
  for (const [text, refusal] of [["", /Restore api in engineering\/platform.toml/],
    [mapOf("api").replace("api =", "service ="), /Restore api in engineering\/platform.toml/], [moved("web"), /Restore the place of api/]]) {
    assert.equal((await build(text)).choice, "stop");
    assert.deepEqual(asked[0], ["again", "drop", "stop"]);
    assert.match(asked[1], refusal);
    for (const path of Object.values(places)) assert.equal(git(path, "branch", "--show-current"), "epic/build");
  }
  // The next milestone begins with the gate of each repository.
  const ready = git(web, "rev-parse", "HEAD");
  git(web, "rm", "-q", "t3.json");
  git(web, "commit", "-qm", "no gate");
  assert.equal((await build(mapOf("api", "web"))).choice, "stop");
  assert.deepEqual(asked[0], ["again", "drop", "stop"]);
  assert.match(asked[1], /web at \w+: .*t3\.json/);
  git(web, "reset", "-q", "--hard", ready);
  assert.equal((await build(`${mapOf("api", "web")}\n`)).choice, "merge");
  // Shared commits are no proof that another checkout is the same member.
  const other = join(dir, "o", "other");
  git(dir, "clone", "-q", "-b", "main", api, other);
  git(other, "remote", "set-url", "origin", `${other}.git`);
  map(moved("other"));
  await assert.rejects(resume(), /Restore the place of api/);
  await assert.rejects(setupOf(project, branch, "main", "another", undefined, issue).run(), /Restore the place of api/);
  assert.equal(git(other, "branch", "--list", branch), "");
  map(mapOf("api", "web").replace('"../.."', '"../../."'));
  const next = await setupOf(project, branch, "main", "owner", await resume(), issue).run();
  assert.equal(next.bases.web, git(web, "rev-parse", "main"));
  map(mapOf("web"));
  await assert.rejects(resume("later"), /Restore api/);
});

// A program `p` on a platform whose branch `feature` alone has the map. `select(names, base, options)` is where it goes
// on from, with the starting records of `names` on its issue.
const recorded = () => {
  const s = store("worker");
  git(s.project, "rm", "-q", MAP);
  git(s.project, "commit", "-qm", "no map");
  const branch = "program/p";
  git(s.project, "branch", "feature", "HEAD~");
  const starts = { platform: { head: git(s.project, "rev-parse", "feature"), path: "." }, worker: { head: git(s.worker, "rev-parse", "HEAD"), path: "../worker" } };
  const refs = () => [s.project, s.worker].map((path) => git(path, "show-ref"));
  const select = async (names, base, options) => {
    const bodies = names.length ? [`<!-- t3 program p bases ${names.map((name) => basePair(name, starts[name])).join(" ")} -->`] : [];
    const before = refs();
    const { projects } = await selectProjects(s.project, branch, basesFrom(branch, bodies), base, options);
    // Only the workflow advances a branch, once it verified the history of the milestones.
    assert.deepEqual(refs(), before);
    return Object.fromEntries(Object.entries(projects).map(([name, project]) => [name, project.base]));
  };
  return { ...s, branch, starts, select };
};

test("a program cut off before its branches were made goes on from the commit pinned with its goal, by the map of that commit", async () => {
  const { project, worker, starts, select } = recorded();
  const { platform, worker: member } = Object.fromEntries(Object.entries(starts).map(([name, { head }]) => [name, head]));
  assert.deepEqual(await select([], undefined, { start: platform }), { platform, worker: member });
  assert.deepEqual(await select([]), { platform: git(project, "rev-parse", "HEAD") });
  // A member the map gained after the start has no record: it starts where the owner says, or where it stands.
  const moved = commit(worker, "other", "unrelated work");
  git(worker, "branch", "stable", member);
  git(project, "branch", "stable", "feature");
  assert.deepEqual(await select(["platform"]), { platform, worker: moved });
  assert.deepEqual(await select(["platform"], "stable"), { platform, worker: member });
});

test("a recorded member without a program branch goes on from its own recorded commit, wherever its checkout stands", async () => {
  const { worker, starts, select } = recorded();
  commit(worker, "other", "unrelated work");
  assert.deepEqual(await select(["platform", "worker"]), { platform: starts.platform.head, worker: starts.worker.head });
  assert.equal(git(worker, "branch", "--list", "program/p"), "");
});

test("a newer commit of the program's branch on origin is where it goes on, unless only this machine is asked", async () => {
  const { dir, project, branch, starts, select } = recorded();
  git(project, "push", "-q", "origin", `feature:refs/heads/${branch}`);
  git(project, "branch", branch, "feature");
  const author = join(dir, "o", "author");
  git(dir, "clone", "-qb", branch, `${project}.git`, author);
  const next = commit(author, "ROADMAP.md", "# Plan");
  git(author, "push", "-q", "origin", branch);
  assert.equal((await select(["platform", "worker"])).platform, next);
  assert.equal((await select(["platform", "worker"], undefined, { localOnly: true })).platform, starts.platform.head);
});

test("a program leaves a branch that somebody rebases, in its own worktree or in theirs, and goes on once they have ended that", async () => {
  for (const own of [true, false]) {
    const s = store();
    const branch = "program/p";
    const setup = await setupOf(s.project, branch, "main", "next", undefined, issue).run();
    git(setup.worktree, "push", "-q", "origin", branch);
    const author = join(s.dir, "o", "author");
    git(s.dir, "clone", "-qb", branch, `${s.project}.git`, author);
    const next = commit(author, "ROADMAP.md", "# Plan");
    git(author, "push", "-q", "origin", branch);
    const theirs = join(s.dir, "o", "theirs");
    if (!own) {
      git(setup.worktree, "switch", "-q", "--detach");
      git(s.project, "worktree", "add", "-q", theirs, branch);
    }
    const at = own ? setup.worktree : theirs, before = git(at, "rev-parse", "HEAD");
    assert.throws(() => execFileSync("git", ["rebase", "-q", "--exec", "false", "--root"], { cwd: at, stdio: "pipe", env: { ...process.env, GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.org" } }));
    const resume = () => resumeOf("p", branch, s.project, "main", issue, [], "next").run();
    const waits = async (text, why = own ? `Nobody has ended the rebase of program/p in ${at}` : `${at} has program/p, and the run works on that in ${setup.worktree}`) =>
      assert.rejects(resume(), ({ message, advice }) => (assert.equal(message, why), assert.match(advice, text), true));
    await waits(/^Finish the rebase (?:of program\/p )?there: .* git -C '\S+' rebase --continue\. To take it back, first copy .* rebase --abort/);
    assert.equal(git(s.project, "rev-parse", branch), before);
    if (own) await assert.rejects(home(at, branch, [], "next").run(), /Finish the rebase of program\/p there: .* rebase --abort, then run t3 workflow resume next/);
    git(at, "rebase", "--abort");
    if (!own) {
      await waits(/^Switch that checkout to another branch$/);
      git(theirs, "switch", "-q", "--detach");
      git(setup.worktree, "switch", "-q", branch);
    }
    await resume();
    assert.equal(git(s.project, "rev-parse", branch), next);
  }
});

// Somebody at work in the folder `theirs`, by the way that Git keeps `branch` for them, with what the advice says and how they end it.
const author = { GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.org" };
const begin = (cwd, ...args) => execFileSync("git", args, { cwd, stdio: "pipe", env: { ...process.env, ...author } });
const stuck = (cwd, ...args) => assert.throws(() => begin(cwd, ...args));
for (const [what, take, advice, end] of [
  ["a bisection of it", ({ project, theirs, branch }) => { git(project, "worktree", "add", "-q", theirs, branch); begin(theirs, "bisect", "start", "HEAD", "HEAD~1"); },
    /^End the bisection there with git -C '\S+theirs' bisect reset\. Then switch that checkout to another branch$/, ({ theirs }) => { begin(theirs, "bisect", "reset"); git(theirs, "switch", "-q", "--detach"); }],
  ["a rebase of a branch that follows it", ({ project, theirs, branch }) => { git(project, "worktree", "add", "-qb", "feature", theirs, branch); commit(theirs, "feature", "on"); stuck(theirs, "rebase", "-q", "--update-refs", "--exec", "false", "--root"); },
    /^Finish the rebase there: .* git -C '\S+theirs' rebase --abort\. Then switch that checkout to another branch$/, ({ theirs }) => begin(theirs, "rebase", "--abort")],
  ["a rebase in a folder that is away", ({ project, theirs, branch }) => { git(project, "worktree", "add", "-q", theirs, branch); stuck(theirs, "rebase", "-q", "--exec", "false", "--root"); renameSync(theirs, `${theirs}-away`); },
    /^Put that worktree back\. If it is gone for good, run git -C '\S+store' worktree remove --force --force '\S+theirs'$/, ({ theirs }) => { renameSync(`${theirs}-away`, theirs); begin(theirs, "rebase", "--abort"); git(theirs, "switch", "-q", "--detach"); }],
  ["a second checkout of it", ({ project, theirs, branch, own }) => { git(own, "switch", "-q", branch); git(project, "worktree", "add", "-q", "--force", theirs, branch); },
    /^Switch that checkout to another branch$/, ({ theirs }) => git(theirs, "switch", "-q", "--detach")],
]) test(`a program leaves its branch where it is while somebody has ${what}, and goes on once they have ended that`, async () => {
  const s = store(), branch = "program/p";
  const { worktree: own } = await setupOf(s.project, branch, "main", "next", undefined, issue).run();
  const before = commit(own, "notes", "one");
  git(own, "push", "-q", "origin", branch);
  const other = join(s.dir, "o", "author");
  git(s.dir, "clone", "-qb", branch, `${s.project}.git`, other);
  const next = commit(other, "ROADMAP.md", "# Plan");
  git(other, "push", "-q", "origin", branch);
  git(own, "switch", "-q", "--detach");
  const at = { project: s.project, theirs: join(s.dir, "o", "theirs"), branch, own };
  take(at);
  const resume = () => resumeOf("p", branch, s.project, "main", issue, [], "next").run();
  await assert.rejects(resume(), (cause) => (assert.match(cause.message, /theirs has program\/p, and the run works on that in \S+program-p$/), assert.match(cause.advice, advice), true));
  assert.equal(git(s.project, "rev-parse", branch), before);
  assert.equal(existsSync(at.theirs) ? git(at.theirs, "status", "--porcelain") : "", "");
  end(at);
  await resume();
  assert.equal(git(s.project, "rev-parse", branch), next);
});

test("a program leaves its branch where it is while Git can't tell who has it", async (t) => {
  const s = store(), branch = "program/p";
  git(s.project, "branch", branch);
  const theirs = join(s.dir, "o", "theirs"), look = () => freeIn(s.project, branch, join(s.dir, "own")).run();
  await look();
  // The look needs no transport, whatever a person allows.
  git(s.project, "config", "protocol.file.allow", "never");
  git(s.project, "worktree", "add", "-q", theirs, branch);
  stuck(theirs, "rebase", "-q", "--exec", "false", "--root");
  await assert.rejects(look(), /theirs has program\/p/);
  const bin = join(s.dir, "bin"), real = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
  mkdirSync(bin);
  writeFileSync(join(bin, "git"), `#!/bin/sh\ncase "$*" in *--dry-run*) echo "fatal: no memory" >&2; exit 128;; esac\nexec '${real}' "$@"\n`, { mode: 0o755 });
  t.mock.property(process, "env", { ...process.env, PATH: `${bin}:${process.env.PATH}` });
  await assert.rejects(look(), /Git can't tell in \S+store who has program\/p: fatal: no memory/);
});

test("the draft of a stopped milestone stays where it is while the main checkout has the program's branch, and goes to a stash after that", async () => {
  const s = store(), branch = "program/p", build = "milestone/p-m1";
  const { worktree } = await setupOf(s.project, branch, "main", "next", undefined, issue).run();
  git(worktree, "switch", "-qc", build);
  writeFileSync(join(worktree, "draft"), "work");
  git(s.project, "switch", "-q", branch);
  const back = () => home(worktree, branch, [build], "next").run();
  await assert.rejects(back(), /o\/store has program\/p, and the run works on that in \S+program-p\. Switch that checkout to another branch, then run t3 workflow resume next/);
  assert.deepEqual([readFileSync(join(worktree, "draft"), "utf8"), git(worktree, "stash", "list")], ["work", ""]);
  git(s.project, "switch", "-q", "main");
  await back();
  assert.equal(git(worktree, "show", "stash^3:draft"), "work");
});

test("what Git ignored by a rule that came with a rebase goes into no stash once a person has taken that back", async () => {
  const s = store(), branch = "program/p", build = "milestone/p-m1";
  const { worktree } = await setupOf(s.project, branch, "main", "next", undefined, issue).run();
  git(worktree, "switch", "-qc", "rules");
  writeFileSync(join(worktree, ".gitignore"), "*.local\n");
  git(worktree, "add", ".gitignore");
  commit(worktree, "cart", "theirs");
  git(worktree, "switch", "-qc", build, branch);
  commit(worktree, "cart", "ours");
  await noted("one", { worktree, branch: build }, await tree(worktree).run()).run();
  stuck(worktree, "rebase", "-q", "rules");
  writeFileSync(join(worktree, "draft.local"), "private");
  const back = () => home(worktree, branch, [build], "next").run();
  const { message } = await back().then(assert.fail, (cause) => cause);
  const [, abort] = /To take it back, first copy what you need from there, since Git resets each changed file, .*Then run (git -C '\S+' rebase --abort)/.exec(message) ?? assert.fail(message);
  execFileSync("sh", ["-ec", abort], { stdio: "pipe" });
  await assert.rejects(back(), /Git ignored draft\.local in \S+program-p, and the rule for that has gone/);
  assert.deepEqual([readFileSync(join(worktree, "draft.local"), "utf8"), git(worktree, "stash", "list")], ["private", ""]);
});

test("starting records that are damaged, name another place or are missing for an existing branch stop the recovery", async () => {
  const { project, branch, starts, select } = recorded();
  assert.throws(() => basesFrom(branch, [`<!-- t3 program p bases platform=${starts.platform.head} -->`]), /Invalid or conflicting starting records/);
  git(project, "branch", branch, "feature");
  await assert.rejects(select([]), /Missing starting commit/);
  starts.worker.path = "../other";
  await assert.rejects(select(["platform", "worker"]), /Restore the place of worker/);
});

test("a recovery that takes in the program's branch of origin waits while the folder of a submodule that becomes a file has something in it", async () => {
  const { project } = store();
  const branch = "program/ahead";
  const { worktree } = await setupOf(project, branch, "main", "owner", undefined, issue).run();
  const tip = submoduleGone(worktree);
  const local = git(worktree, "rev-parse", "HEAD");
  git(project, "push", "-q", "origin", `${tip}:refs/heads/${branch}`);
  const sync = () => syncProgram(branch, "owner", { path: project, local, tip }).run();
  await assert.rejects(sync(), /Git would write over part in \S+, and has no copy of it/);
  assert.deepEqual([readFileSync(join(worktree, "part/local"), "utf8"), git(worktree, "rev-parse", "HEAD")], ["mine", local]);
  rmSync(join(worktree, "part/local"));
  await sync();
  assert.equal(git(worktree, "rev-parse", "HEAD"), tip);
});
