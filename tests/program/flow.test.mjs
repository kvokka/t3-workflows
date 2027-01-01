// A milestone from its plan to its merge, through the real worktree, child result, stand and fast-forward steps, and
// what the next run takes over from it. Only T3, GitHub and the sessions are played.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { fakeGitHub } from "../support/github.mjs";
import { startedBy } from "../support/records.mjs";
import { GATE, mapOf, sandbox, tasks } from "../support/repos.mjs";
import { assertReviewBrief, commands, fakeAgent, fakeStart, fakeStep, git, records, refused, replay } from "../support/runtime.mjs";
import { toolPath } from "../../src/engine/tools.mjs";

T3.stop = (reason) => Effect.fail(new Error(reason));
const { tree } = await import("../../src/git/tree.mjs");
const { plainKey } = await import("../../src/engine/keys.mjs");
const { default: program } = await import("../../program.mjs");
const { default: loop } = await import("../../review-loop.mjs");
const { settledAt } = await import("../../src/program/told.mjs");
const { resumeOf } = await import("../../src/program/resume.mjs");

const url = "https://github.com/o/product";
const issue = url + "/issues/1";
const branch = "program/parent";
const limits = { ciCycles: 5, reviews: 2 };
const deferred = { qa: [{ id: "download", action: "Verify UTF-8 download" }], e2e: { write: "", run: { mode: "named", names: ["legacy_csv"] } } };
const ended = { run: { status: "cancelled", endedAt: "then" }, steps: [{ name: "onEnd", status: "completed" }] };
const folders = [];
after(() => folders.forEach((cleanup) => cleanup()));
commands.on = (file) => file === toolPath("usage.mjs") ? refused("PRIVATE-usage") : undefined;

// A program whose first build ends as `status`, in a project with a stand or without one (`bare`). `play()` runs its
// first milestone. It leaves the runs that built, the commit `checked` of the build and the input of the next run
// (`successor`). While `offline`, no call to GitHub gets through.
const scenario = (status, bare = false) => {
  records.clear();
  const { dir, repo, cleanup } = sandbox("program-flow");
  folders.push(cleanup);
  process.env.TMPDIR = dir;
  const hub = fakeGitHub(url);
  hub.issue(issue, { title: "Export" });
  const project = repo("product", { files: { "tasks.toml": GATE }, origin: true });
  const s = { dir, hub, project, origin: project + ".git", history: replay(), runs: [], offline: false };
  hub.on = (args, go) => s.offline ? refused("offline") : go();
  // Only the requested base has a usable gate. The main checkout has a different, invalid map.
  git(project, "branch", "feature");
  mkdirSync(join(project, "engineering"));
  writeFileSync(join(project, "engineering/platform.toml"), "broken");
  writeFileSync(join(project, "tasks.toml"), "");
  git(project, "add", ".");
  git(project, "commit", "-qm", "other project state");
  Object.assign(T3, {
    ask: (name, { data, choices }) => Effect.sync(() => {
      assert.equal(name, "owner-merge-1");
      assert.deepEqual(choices.map((c) => c.value), ["again", "stop"]);
      assert.ok(data.body.includes(s.checked));
      assert.match(data.body, /Enable test access at https:\/\/example.org\/settings/);
      assert.notEqual(git(project, "rev-parse", branch), s.checked);
      writeFileSync(join(dir, "access"), s.checked);
      return { value: { choice: "again" } };
    }),
    agent: s.history.agent((name, { brief, model }) => {
      s.model = model;
      if (name === "milestone-1-review-1") {
        assertReviewBrief(brief);
        assert.match(brief, /Export orders/);
        if (bare) {
          assert.match(brief, /each QA action.*stand:up.*build task.*blocking finding/s);
          assert.match(brief, /QA scenarios.*download.*Verify UTF-8 download/s);
          assert.match(brief, /Reject QA actions that require stopping the stand/);
        }
        if (!bare) assert.match(brief, /to run: `export`, `owner's orders`/);
        return { outcome: "done", value: { findings: [] } };
      }
      assert.equal(name, "milestone-1");
      s.architect = model;
      return { outcome: "done", value: {
        done: false, title: "Export", task: "Export orders", note: "",
        ...(bare ? deferred : { e2e: { write: "", run: { mode: "named", names: ["export", "owner's orders"] } } }),
      } };
    }),
    runs: ({ workflow, tag }) => Effect.succeed(s.runs.filter((r) => (!workflow || r.workflow === workflow) && !tag)),
    start: fakeStart(async ({ name }, input, { key }) => {
      if (name === "program") {
        assert.equal(key, "parent/m2/parent");
        const { report, ...chain } = input.chain;
        assert.deepEqual(chain, { first: "parent", milestone: 2 });
        assert.match(report, bare ? /not checked.*no task `stand:up`/ : /exited 75[\s\S]*end-to-end tests pass/);
        s.successor = input;
        s.runs.push({ id: "next", workflow: name, key, status: "running", endedAt: null });
        return { runId: "next" };
      }
      assert.equal(name, "review-loop");
      const { ciCycles, reviews, worktree, parent } = input;
      assert.deepEqual({ ciCycles, reviews }, limits);
      assert.deepEqual({ ...parent, key: plainKey(parent.key) }, { run: "parent", tag: "m1", key, branch: "milestone/parent-m1", head: git(worktree, "rev-parse", "HEAD"), lender: branch, issue });
      assert.equal(input.base, git(project, "rev-parse", branch));
      s.build = input;
      s.building?.();
      if (status === "stopped") git(worktree, "switch", "-qc", "personal-work");
      const checks = { check: "test -f tasks.toml" };
      const stand = {
        "stand:up": `test -f "$TMPDIR/access" || { echo 'Enable test access at https://example.org/settings' >&2; exit 75; }
            test -f "$TMPDIR/stopped" && test "$(git rev-parse HEAD)" = "$(cat "$TMPDIR/access")"`,
        "stand:down": 'touch "$TMPDIR/stopped"',
        "stand:e2e": `test -f tasks.toml && sh -c 'test "$#" = 2 && test "$1" = export && test "$2" = "$0"' "owner's orders"`,
      };
      writeFileSync(join(worktree, "tasks.toml"), tasks(bare ? checks : { ...checks, ...stand }));
      git(worktree, "add", "tasks.toml");
      git(worktree, "commit", "-qm", "export");
      s.checked = git(worktree, "rev-parse", "HEAD");
      const disposition = status === "stopped" ? status : "passed";
      records.set("run-results/build", { disposition, outcome: disposition === "passed" ? "passed: CI 1/15 · review 1/3 · 10/10" : disposition, branch: git(worktree, "branch", "--show-current"), worktree, score: 10, head: s.checked, summary: "", left: await tree(worktree).run() });
      s.runs.push({ id: "build", title: "Build", workflow: name, key, status, endedAt: "then" });
      return { runId: "build" };
    }),
  });
  s.play = () => s.history.run(program.body({ project, issue, base: "feature", goal: "Export orders", ...limits }, { id: "parent" }));
  return s;
};
// The comment that closes a milestone's issue.
const closingOf = (hub) => [...hub.issues.values()].flatMap(({ comments }) => comments).find(({ body }) => / m1 closed /.test(body)).body;
// The milestone is built, checked and merged, and the run of the next one is started.
const merged = async (bare, prepare) => {
  const s = scenario("completed", bare);
  prepare?.(s);
  const result = await s.play();
  assert.deepEqual([result.choice, result.next], ["merge", "next"]);
  assert.equal(git(s.project, "rev-parse", branch), s.checked);
  assert.equal(git(s.origin, "rev-parse", branch), s.checked);
  assert.equal((await settledAt(s.project, issue, "parent", 1).run()).fell, bare);
  assert.ok(![...records.keys()].some((key) => key.startsWith("stands/")));
  // The usage count failed: the report on the program's issue names its step and keeps its output out.
  assert.match(s.hub.issues.get(issue).comments.at(-1).body, /^## Milestone 1 merged[^]*Usage count failed.*\[usage-1\].*run=parent/);
  assert.ok(!s.hub.calls.join("\n").includes("PRIVATE-usage"));
  // The closing comment gives the verdict of the loop once, or what its stand made of it.
  assert.match(closingOf(s.hub), bare ? /^not checked: passed: CI 1\/15/m : /^passed: CI 1\/15 · review 1\/3 · 10\/10$/m);
  assert.doesNotMatch(closingOf(s.hub), /passed: passed/);
  return s;
};

test("a build cancelled without an accepted result is not merged, and is told only once its cleanup has ended", async () => {
  const s = scenario("cancelled");
  const cleanup = (status) => { commands.runs.build = { run: { status: "cancelled" }, steps: [{ name: "onEnd", status }] }; };
  cleanup("failed");
  await assert.rejects(s.play(), /Cleanup failed/);
  cleanup("completed");
  await assert.rejects(s.play(), /build cancelled without an accepted result.*Not merged/);
  assert.equal(git(s.project, "rev-parse", branch), git(s.project, "rev-parse", "feature"));
  assert.ok(!s.history.journal.has("next"));
  assert.deepEqual(s.runs.map((r) => r.id), ["build"]);
});

test("a build that ended on another branch than its milestone's is not merged, and the branch it left stays", async () => {
  const s = scenario("stopped");
  await assert.rejects(s.play(), /The last session in \S+ left it on personal-work instead of milestone\/parent-m1\. Switch back to milestone\/parent-m1, and merge personal-work there if its commits belong to the work, then run t3 workflow resume parent/);
  assert.equal(git(s.project, "rev-parse", "personal-work"), s.checked);
  assert.equal(git(s.project, "rev-parse", branch), git(s.project, "rev-parse", "feature"));
  assert.ok(!s.history.journal.has("diff-1"));
  // A person decides about its commit, and the program goes on from where the milestone's branch stands.
  const worktree = records.get("run-results/build").worktree;
  git(worktree, "switch", "-q", "milestone/parent-m1");
  let asked;
  T3.ask = (_, { choices }) => Effect.sync(() => {
    asked = choices.map(({ value }) => value);
    return { value: { choice: "stop" } };
  });
  await s.play().catch(() => {});
  assert.deepEqual(asked, ["drop", "stop"]);
  assert.equal(git(s.project, "rev-parse", "milestone/parent-m1"), git(s.project, "rev-parse", "feature"));
});

test("a milestone whose stand comes up only after the owner helped is merged once its tests pass there, and the stand is down", async () => {
  await merged(false);
});

test("a project without a stand has its milestone merged with the checks not made, which outlive a repair the owner drops", async () => {
  const s = await merged(true);
  const { project, history, checked } = s;
  const recover = () => resumeOf("parent", branch, project, "feature", issue, [], "recovery").run();
  assert.deepEqual((await recover()).deferred, deferred);
  history.journal.clear();
  let reviewed;
  T3.agent = history.agent((name, { brief }) => {
    if (name === "milestone-1") assert.match(brief, /After approval.*hosted checks.*pending/s);
    if (name === "milestone-2") assert.match(brief, /Missing CSV check/);
    else assert.ok(brief.includes(JSON.stringify(deferred)), name);
    if (name === "milestone-1") return { outcome: "done", value: {
      done: true, note: "Export", coverage: [{ criterion: "Export", repo: "platform", file: "tasks.toml", line: 1 }],
    } };
    if (name === "completion-1") {
      assert.equal(s.hub.pulls[0].isDraft, true);
      assert.match(brief, /After this review.*final commits.*ready for review/s);
      assert.match(brief, /checks that start on readiness.*Report missing evidence.*known failures/s);
      reviewed = readFileSync(/The file `(.+?)` contains what the workflow wrote/.exec(brief)[1], "utf8");
      return { outcome: "done", value: { gaps: ["Missing CSV check"] } };
    }
    if (name.startsWith("milestone-2-review-")) return { outcome: "done", value: { findings: [] } };
    return { outcome: "done", value: {
      done: false, title: "Verify", task: "Repair the stand", note: "", ...deferred,
      qa: [...deferred.qa, { id: "preview", action: "Preview the report" }],
    } };
  });
  // The owner drops a repair attempt with extra checks. Only the accepted work remains.
  T3.ask = () => Effect.succeed({ value: { choice: "drop" } });
  T3.start = fakeStart(({ name }, input, { key }) => {
    if (name === "program") {
      assert.deepEqual([input.chain.first, input.chain.milestone], ["parent", 3]);
      return { runId: "third" };
    }
    assert.doesNotMatch(input.task, /legacy_csv|UTF-8 download/);
    writeFileSync(join(input.worktree, "repair"), "attempt");
    git(input.worktree, "add", "repair");
    git(input.worktree, "commit", "-qm", "repair");
    records.set("run-results/repair", { ...records.get("run-results/build"), branch: input.parent.branch, head: git(input.worktree, "rev-parse", "HEAD") });
    s.runs.push({ id: "repair", title: "Repair", workflow: name, key, status: "completed", endedAt: "then" });
    return { runId: "repair" };
  });
  assert.equal((await history.run(program.body(s.successor, { id: "next" }))).choice, "drop");
  assert.equal(git(project, "rev-parse", branch), checked);
  // The completion review reads what the runs wrote on the issue of each milestone.
  assert.match(reviewed, /^# https:\/\/github\.com\/o\/product\/issues\/\d+$/m);
  assert.match(reviewed, /^Merged into `program\/parent`/m);
  const dropped = await recover();
  assert.deepEqual([dropped.milestone, dropped.deferred], [3, deferred]);
});

test("a program keeps its settings for the build it waits for, and the run of the next milestone reads the settings file anew", async () => {
  const write = (dir, model) => {
    const folder = join(dir, ".config", "t3-workflows");
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "settings.toml"), `[roles.architect]\nmodel = "${model}"\n`);
  };
  const s = await merged(true, (s) => {
    write(s.dir, "gpt-6-luna");
    // The owner edits the file while the milestone is built.
    s.building = () => write(s.dir, "gpt-6.1-terra");
  });
  assert.equal(s.architect.model, "gpt-6-luna");
  assert.equal(records.get(`run-settings/${s.build.parent.run}`).settings.roles.architect.model, "gpt-6-luna");
  for (const input of [s.build, s.successor]) assert.ok(!("settings" in input));
  const next = replay();
  let planned;
  T3.agent = next.agent((_, { model }) => {
    planned = model.model;
    return { outcome: "done", value: { done: false, stop: "Stop here", note: "" } };
  });
  await assert.rejects(next.run(program.body(s.successor, { id: "next" })), /owner directed the program to stop/);
  assert.equal(planned, "gpt-6.1-terra");
});

test("a product of several repositories has its milestone built by one epic in the program's worktrees, then every repository merged, published and closed", async () => {
  records.clear();
  const { dir, repo, cleanup } = sandbox("program-epic");
  folders.push(cleanup);
  process.env.TMPDIR = dir;
  const api = repo("api", { files: { "tasks.toml": GATE }, origin: true });
  const project = repo("product", { files: { "tasks.toml": GATE, "engineering/platform.toml": mapOf("api") }, origin: true });
  // GitHub has both repositories. The task of the member is an issue of its own, under the milestone's.
  const service = fakeGitHub("https://github.com/o/api"), ofApi = commands.gh;
  const hub = fakeGitHub(url);
  hub.on = (args, go, options) => /\/api(?:\/|$)/.test(options.cwd) ? ofApi(args, options) : go();
  hub.issue(issue, { title: "Export" });
  const task = service.issue("https://github.com/o/api/issues/1", { body: "<!-- t3 epic e1 api -->", viewerDidAuthor: true });
  const heads = {}, pushed = [], runs = [];
  let refs;
  const { on } = commands;
  commands.on = (file, args, { cwd }) => {
    if (file === "git" && args[0] === "push" && !args.includes("--dry-run")) pushed.push(cwd);
    return on(file, args);
  };
  const history = replay();
  T3.agent = history.agent((name, { brief }) => {
    assert.equal(name, "milestone-1"); // the epic has the plan reviewed
    refs = readFileSync(/^\[EP: coder\]\n\[EP refs: (.+)\]\n/.exec(brief)[1], "utf8");
    return { outcome: "done", value: { done: false, title: "Export", task: "Export orders", note: "", decisions: ["Pick a currency"] } };
  });
  T3.runs = () => Effect.succeed(runs);
  T3.start = fakeStart(({ name }, input, { key }) => {
    if (name === "program") return { runId: "next" };
    assert.equal(name, "epic");
    const { worktrees, parent } = input;
    assert.deepEqual([input.project, input.base, input.push, input.ciCycles], [project, branch, false, 5]);
    assert.equal(records.get("run-settings/parent").settings.roles.reviewer.model, "sonnet");
    assert.deepEqual([parent.run, parent.tag, plainKey(parent.key), key], ["parent", "m1", key, "parent/m1"]);
    assert.match(parent.plan, /merge automatically[^]*Pick a currency/);
    task.parent = input.issue;
    hub.issues.set(task.url, task);
    for (const [name, path] of Object.entries(worktrees)) {
      assert.equal(parent.heads[name], git(path, "rev-parse", "HEAD"));
      git(path, "switch", "-qc", "epic/e1");
      git(path, "commit", "-q", "--allow-empty", "-m", "export");
      heads[name] = git(path, "rev-parse", "HEAD");
    }
    const row = (repo, path, issue) => ({ repo, path, worktree: worktrees[repo], head: heads[repo], issue, pull: null });
    records.set("run-results/e1", { disposition: "passed", outcome: "the loops passed", branch: "epic/e1", summary: "The whole summary",
      brief: { done: "Orders can be exported", owner: [] }, repos: [row("api", api, task.url), row("platform", project, null)] });
    runs.push({ id: "e1", title: "Export", workflow: name, key, status: "completed", endedAt: "then" });
    return { runId: "e1" };
  });
  const result = await history.run(program.body({ project, issue, goal: "Export orders", ciCycles: 5, roles: { reviewer: { model: "sonnet" } } }, { id: "parent" }));
  commands.on = on;
  assert.deepEqual([result.choice, result.next], ["merge", "next"]);
  assert.equal(refs, `[refs]\napi = "${branch}"\n`);
  for (const [name, path] of Object.entries({ platform: project, api })) {
    assert.equal(git(`${path}.git`, "rev-parse", branch), heads[name]);
    // The default branch is the owner's to move.
    for (const at of [path, `${path}.git`]) assert.equal(git(at, "rev-parse", "main"), git(path, "rev-parse", "HEAD"));
  }
  assert.deepEqual(pushed, [project, api]);
  assert.equal(task.stateReason, "COMPLETED");
  assert.match(closingOf(hub), /^passed: the loops passed$/m);
  assert.match(hub.issues.get(issue).comments.at(-1).body, /Orders can be exported/);
  // A draft per repository. Neither closes the program's issue, and the member's closes its own task.
  assert.deepEqual([...hub.pulls, ...service.pulls].map((p) => [p.isDraft, p.body.includes(`Part of ${issue}.`), p.body.includes(`Closes ${task.url}`)]),
    [[true, true, false], [true, true, true]]);
});

// Recovery must shelve the edits of the interrupted build before the architect and the replacement loop read the work
// that remains.
test("a next build cut off on its own branch is shelved, and a replacement loop takes its work without a private word in public", async () => {
  const s = await merged(true);
  const { project, hub } = s;
  const { worktree } = records.get("run-results/build");
  git(worktree, "switch", "-qc", "milestone/parent-m2");
  Object.assign(commands.runs, { interrupted: ended, recovery: { run: { endedAt: null }, steps: [] } });
  T3.step = fakeStep((name, _, body) => name === "keep-answer-1" ? Effect.andThen(body, Effect.fail(new Error("cancel after answer"))) : body);
  T3.agent = fakeAgent(() => {
    writeFileSync(join(worktree, "unfinished"), "pending");
    return { outcome: "done", value: {
      status: "blocked", question: "Which file?", report: "x".repeat(6100) + "last detail", observations: [],
    } };
  });
  T3.ask = () => Effect.succeed({ value: { choice: "answer", reason: "private-csv" } });
  s.offline = true;
  await assert.rejects(loop.body({ project, worktree, task: "Export orders" }, { id: "interrupted" }).run(), /cancel after answer/);
  startedBy("owner", { workflow: "review-loop", key: "parent/m2" });
  s.offline = false;
  // The program's run that was cut off had opened the milestone's issue.
  hub.issue(url + "/issues/3", { title: "Milestone 2: Finish", body: "<!-- t3 program parent m2 -->", viewerDidAuthor: true, parent: issue });
  const steps = [];
  T3.step = fakeStep((name, _, body) => {
    steps.push(name);
    return name === "loop-2" ? Effect.fail(new Error("cut at replacement build")) : body;
  });
  const prior = records.get("review-loop/runs/interrupted");
  const stand = ["owner/e2e-write-2", "owner/e2e-fix-2-1", "owner/stand-fix-2-1", "owner/e2e-write-20", "other/e2e-write-2"]
    .map((key, i) => {
      const id = "stand" + i;
      records.set("review-loop/runs/" + id, { ...prior, history: ["stand detail"], answers: ["private-" + id] });
      startedBy(key.split("/")[0], { workflow: "review-loop", key });
      return { key, id };
    });
  // Somebody gave a loop of theirs the key of another repair.
  records.set("review-loop/runs/stand5", { ...prior, history: ["stand detail"], answers: ["private-stand5"] });
  stand.push({ key: "owner/stand-fix-2-2", id: "stand5" });
  T3.runs = ({ workflow, keyPrefix, tag }) => Effect.succeed(
    workflow === "program" && tag === "program-parent" ? [{ id: "owner", endedAt: "then" }]
      : workflow === "review-loop" && tag === "m2" ? stand
      : workflow === "review-loop" && keyPrefix === "parent/m"
        ? [{ workflow, key: "parent/m2", id: "interrupted", status: "cancelled", endedAt: "then" }] : []);
  let stash, next;
  T3.agent = fakeAgent((name, { brief }) => {
    assert.equal(name, "milestone-1");
    assert.equal(git(worktree, "branch", "--show-current"), branch);
    stash = git(worktree, "rev-parse", "stash");
    assert.match(brief, /Milestone 2 did not end/);
    assert.ok(brief.includes(stash));
    assert.doesNotMatch(brief, /stash apply/);
    assert.match(brief, /last detail.*Which file\?.*private-csv.*review-loop\/runs\/interrupted/s);
    return { outcome: "done", value: {
      done: false, title: "Finish", task: "Finish the export", note: "",
    } };
  });
  T3.start = fakeStart(({ name }, input, { key }) => {
    assert.deepEqual([name, key, input.worktree], ["review-loop", "parent/m2.2", worktree]);
    const { begun } = input.parent;
    assert.ok(begun.includes(stash));
    for (const i of [0, 1, 2]) assert.ok(begun.includes("private-stand" + i));
    assert.doesNotMatch(begun, /private-stand[345]/);
    assert.doesNotMatch(input.task, /private-/);
    next = input;
    return { runId: "replacement" };
  });
  await assert.rejects(program.body({ project, goal: "Export orders", program: "parent", planReviewers: [] }, { id: "recovery" }).run(), /cut at replacement build/);
  assert.deepEqual(steps.filter((n) => ["resume", "setup"].includes(n)), ["resume", "setup"]);
  assert.equal(next.issue, url + "/issues/3");
  hub.calls.length = 0;
  T3.ask = (_, { data }) => {
    assert.ok(data.body.includes(worktree) && data.body.includes("format ready"));
    return Effect.succeed({ value: { choice: "answer", reason: "French" } });
  };
  T3.agent = fakeAgent((name, { brief }) => {
    if (name === "summary") {
      assert.doesNotMatch(brief, /private-stand|private-csv|last detail/);
      return { outcome: "done", value: { summary: "Exported" } };
    }
    assert.match(brief, /Finish the export.*last detail.*private-csv/s);
    if (name === "coder-1") assert.match(brief, /git -c apply\.whitespace=nowarn stash apply --index <stash>/);
    else assert.doesNotMatch(brief, /stash apply/);
    const value = name === "coder-1" ? { status: "blocked", report: "format ready", question: "Which language?" }
      : name === "coder-2" ? { status: "done", report: "built" } : { score: 10, findings: [], review: "verified" };
    return { outcome: "done", value: { ...value, observations: [] } };
  });
  assert.equal((await loop.body(next, { id: "replacement" }).run()).disposition, "passed");
  const publicText = hub.calls.join("\n");
  assert.match(publicText, /issue comment.*Which language\?/s);
  assert.doesNotMatch(publicText, /private-stand|private-csv|last detail|format ready/);
  assert.ok(!publicText.includes(worktree));
});
