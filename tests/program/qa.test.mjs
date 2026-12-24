// QA files go through git commit and push. A retry replays T3's journal, including the QA verdict.
import assert from "node:assert/strict";
import { copyFileSync, chmodSync, mkdirSync, symlinkSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fromText } from "../../workflows/src/engine/step.mjs";
import { commands, git, records, refused, replay, threadShow, validate } from "../support/runtime.mjs";
import { fakeGitHub } from "../support/github.mjs";

const tmp = mkdtempSync(join(tmpdir(), "qa-"));
after(() => rmSync(tmp, { recursive: true, force: true }));
const root = join(tmp, "o", "product");
const origin = join(tmp, "o", "product.git");
const url = "https://github.com/o/product";
Object.assign(process.env, {
  HOME: tmp, TMPDIR: join(tmp, "tmp"), XDG_CONFIG_HOME: join(tmp, ".config"), GIT_CONFIG_GLOBAL: join(tmp, ".gitconfig"), GIT_AUTHOR_NAME: "QA", GIT_AUTHOR_EMAIL: "qa@example.org",
  GIT_COMMITTER_NAME: "QA", GIT_COMMITTER_EMAIL: "qa@example.org",
});
mkdirSync(process.env.TMPDIR);
let statuses = 0;
let pushes = 0;
let attempts = 0;
let saving = true;
commands.on = (file, args, options) => {
  if (file === "git" && options.cwd === root && args.includes("status")) statuses++;
  if (file === "git" && args[0] === "push") pushes++;
  if (!threadShow(file, args) || !saving) return;
  assert.equal(args[2], "qa-1-1");
  return { thread: { threadId: args[2], status: "completed", activeRunId: null, pendingBackgroundTasks: [{ taskId: "saving" }] } };
};
// GitHub refuses the first delivery of one QA report, then takes it and loses its reply.
const hub = fakeGitHub(url);
hub.on = (args, go) => {
  if (!args.at(-1).endsWith("<!-- t3 program demo m10 qa-1 -->")) return go();
  return ++attempts === 1 ? refused("rejected") : (go(), refused("reply lost"));
};
const comments = hub.written;

const history = replay();
const { step } = T3;
const sessions = new Map();
T3.agent = history.agent((name, { brief, returns }) => {
  const [folder] = brief.split("\n");
  assert.ok(!sessions.has(name), `QA ran twice: ${name}`);
  sessions.set(name, folder);
  writeFileSync(join(folder, "other.txt"), "unrelated\n");
  if (name === "qa-2-1-recapture") assert.match(brief, /ENOENT.*export\.txt/);
  if (!/^qa-(2|7|8|9)-1$/.test(name)) {
    const data = name.startsWith("qa-5-") ? "short" : name === "qa-6-1" ? "export  \n" : "exported\n";
    writeFileSync(join(folder, "export.txt"), data);
  }
  const checks = [{ id: "export", expected: "Export", state: "pass", seen: "Row exported", shot: "export.txt", bytes: 9 }];
  if (["qa-9-1", "qa-11-1"].includes(name)) checks[0].state = "fail";
  for (const shot of ["../outside.png", "", ".git/hook", "sub/.pre-commit-config.yaml"])
    assert.match(validate(returns, { report: "", checks: [{ ...checks[0], shot }] }), /under/);
  if (name === "qa-8-1-recapture") Object.assign(checks[0], { state: "blocked", shot: "", bytes: 0 });
  const report = name === "qa-10-1" ? "Checked CSV. ".repeat(5000) : "Checked CSV";
  return { outcome: "done", value: { report, checks } };
});
const { stopStands } = await import("../../workflows/src/program/stack.mjs");
const { settle } = await import("../../workflows/src/program/merge.mjs");
const { checkOf } = await import("../../workflows/src/program/stand.mjs");
const { qaResult, evidence, commitEvidence } = await import("../../workflows/src/program/evidence.mjs");

if (process.env.T3_TEST_HOOKS) {
  const hooks = join(tmp, ".config/git/hooks");
  const config = join(tmp, ".config/pre-commit");
  mkdirSync(hooks, { recursive: true });
  mkdirSync(config, { recursive: true });
  const managed = (file) => new URL("../../../dot_config/" + file, import.meta.url);
  copyFileSync(managed("git/hooks/executable_pre-commit"), join(hooks, "pre-commit"));
  chmodSync(join(hooks, "pre-commit"), 0o755);
  symlinkSync("pre-commit", join(hooks, "commit-msg"));
  copyFileSync(managed("pre-commit/pre-commit-config.yaml"), join(config, "pre-commit-config.yaml"));
  writeFileSync(join(tmp, ".gitconfig"), `[core]\n\thooksPath = ${hooks}\n`);
  process.env.GOFLAGS = "-modcacherw"; // prek builds the scanner with Go, whose read-only module cache under this HOME no cleanup removes
}
git(tmp, "init", "--bare", "-q", origin);
const branch = "epic/demo";
git(tmp, "init", "-qb", branch, root);
git(root, "remote", "add", "origin", origin);
git(root, "commit", "-qm", "test: base", "--allow-empty");
git(root, "branch", "program/demo");
const scripts = [
  { name: "ci", command: "true" },
  { name: "stack-up", command: 'test ! -f "$HOME/blocked" || exit 75; test -d "$EPIC_STATE" && echo up >> "$HOME/events"' },
  { name: "stack-down", command: 'echo down >> "$HOME/events"' },
];
writeFileSync(join(root, "t3.json"), JSON.stringify({ scripts }) + "\n");
git(root, "add", "t3.json");
git(root, "commit", "-qm", "test: prepare stand");
const stored = { branch, disposition: "passed", repos: [{ repo: "root", path: root, head: git(root, "rev-parse", "HEAD") }] };
const context = (n) => ({
  input: { root }, branch: "program/demo", id: "demo", run: { id: `run${n}` }, n, m: `m${n}`, prompts: { qa: "{{evidence}}" },
  issue: `${url}/issues/1`, ticket: `${url}/issues/2`, milestone: { title: "CSV", qa: [{ id: "export", action: "Export" }] },
  setup: { places: { root }, repos: {} }, heads: [], shows: [],
});
const check = (n) => history.run(checkOf(context(n), {}, stored));
const folder = (n) => join(tmp, ".t3/workflow-files", `run${n}`, "epic-demo", `${n}-1`);
const verify = (n) => {
  const ref = `qa/demo/m${n}-1`;
  const head = git(origin, "rev-parse", ref);
  assert.equal(git(origin, "log", "-1", "--format=%s", ref), `test(qa): attach evidence for ${ref}`);
  assert.equal(git(origin, "ls-tree", "--name-only", ref), "export.txt");
  assert.equal(git(origin, "show", `${ref}:export.txt`), "exported");
  assert.ok(comments.at(-1).body.includes(`[export.txt](${url}/blob/${head}/export.txt)`));
  assert.ok(!comments.at(-1).body.includes(tmp));
  assert.ok(sessions.has(`qa-${n}-1`));
};
const pass = { id: "A", expected: "Export", seen: "CSV", state: "pass", shot: "a.txt", bytes: 15 };
let restored;

test("a result that arrives before the last writer of its evidence has finished waits for that session, and only then is the evidence pushed and linked", async () => {
  await assert.rejects(check(1), /Agent stop unconfirmed.*qa-1-1/);
  assert.ok(history.journal.has("qa-1-1"));
  for (const step of ["qa-end-1-1", "shots-1-1"]) assert.ok(!history.journal.has(step));
  assert.equal(pushes, 0);
  assert.equal(readFileSync(join(tmp, "events"), "utf8"), "up\n");
  saving = false;
  assert.equal((await check(1)).failed, false);
  assert.ok(history.journal.has("qa-1-1/idle"));
  verify(1);
  // No repair to accept or images to build. Check configuration, startup and both QA boundaries.
  assert.equal(statuses, 4);
  assert.ok(!history.journal.has("heads-1-1") && !history.journal.has("stand-build-1-1"));
  await stopStands("run1").run();
});

test("an evidence file that is missing is captured again by a new session in a new folder", async () => {
  history.journal.clear();
  assert.equal((await check(2)).failed, false);
  verify(2);
  assert.match(history.journal.get("shots-2-1").reason, /ENOENT.*export\.txt/);
  assert.equal(existsSync(join(folder(2), "export.txt")), false);
  assert.equal(existsSync(join(folder(2), ".git")), false);
  const fresh = sessions.get("qa-2-1-recapture");
  assert.ok(history.journal.has("qa-2-1-recapture/idle"));
  assert.notEqual(fresh, folder(2));
  assert.equal(readFileSync(join(fresh, "export.txt"), "utf8"), "exported\n");
  assert.doesNotMatch(comments.at(-1).body, /ENOENT/);
  await stopStands("run2").run();
});

test("a push of the evidence that failed is sent again from the saved commit: without its tag, and without what changed after QA", async () => {
  history.journal.clear();
  git(root, "remote", "set-url", "origin", join(tmp, "o", "missing.git"));
  await assert.rejects(check(3), /git push.*missing\.git/);
  assert.equal(records.has("stands/run3/demo"), false);
  const { path, head: saved } = fromText(history.journal.get("commit-shots-3-1").value);
  rmSync(process.env.TMPDIR, { recursive: true });
  mkdirSync(process.env.TMPDIR);
  assert.notEqual(path, folder(3));
  git(path, "config", "push.followTags", "true");
  git(path, "tag", "-am", "local", "local");
  writeFileSync(join(folder(3), "export.txt"), "changed after QA\n");
  git(root, "remote", "set-url", "origin", origin);
  restored = await check(3);
  assert.equal(restored.shown, null);
  verify(3);
  assert.equal(git(origin, "rev-parse", "qa/demo/m3-1"), saved);
  assert.equal(git(origin, "tag"), "");
  assert.equal(existsSync(path), false);
  assert.equal(readFileSync(join(tmp, "events"), "utf8"), "up\ndown\n".repeat(3));

  assert.equal(sessions.size, 4);
});

test("a second bad capture stops automatic acceptance, and a replay cannot extend the budget", async () => {
  history.journal.clear();
  for (let i = 0; i < 2; i++) {
    const rejected = await check(5);
    assert.equal(rejected.stored.disposition, "stopped");
    assert.match(rejected.stored.outcome, /QA evidence rejected again/);
    assert.equal(records.has("stands/run5/demo"), false);
    assert.equal(git(origin, "branch", "--list", "qa/demo/m5-1"), "");
  }
  assert.equal(sessions.size, 6);
  for (const suffix of ["", "-recapture"]) {
    assert.match(history.journal.get(`shots-5-1${suffix}`).reason, /size changed/);
    assert.equal(readFileSync(join(sessions.get(`qa-5-1${suffix}`), "export.txt"), "utf8"), "short");
  }
  assert.doesNotMatch(comments.at(-1).body, /size changed/);
});

test("after a refused comment and a lost reply to the next one, a resume finds the report by its marker, and the evidence is pushed once", async () => {
  history.journal.clear();
  const before = pushes;
  await assert.rejects(check(10), /reply lost/);
  assert.match(history.journal.get("gh-qa-10-1").reason, /rejected/);
  assert.ok(!records.has("stands/run10/demo"));
  const sent = git(origin, "rev-parse", "qa/demo/m10-1");
  assert.equal((await check(10)).shown, null);
  assert.equal(pushes, before + 1);
  assert.equal(attempts, 2);
  assert.ok(sessions.has("qa-10-1"));
  assert.match(comments.at(-1).body, /text shortened/);
  assert.ok(comments.at(-1).body.includes(`[QA evidence](${url}/tree/${sent})`));
});

test("a delivery that failed stopped the stand: the milestone QA sends back has none left to stop", async () => {
  history.journal.clear();
  git(root, "remote", "set-url", "origin", join(tmp, "o", "missing.git"));
  let builds = 0;
  const sentBack = () => history.run(checkOf(context(11), {}, stored, () => Effect.sync(() => (builds++, { built: {}, stored: null }))));
  await assert.rejects(sentBack(), /git push.*missing\.git/);
  git(root, "remote", "set-url", "origin", origin);
  assert.equal((await sentBack()).stored, null);
  assert.equal(builds, 1);
  assert.ok(history.journal.has("stand-down-gh-shots-11-1") && !history.journal.has("stand-down-11-1"));
});

test("a capture that is missing cannot turn a check that was made into a skip, or erase a failure", async () => {
  for (const n of [8, 9]) {
    history.journal.clear();
    const rejected = await check(n);
    assert.equal(rejected.stored.disposition, "stopped");
    assert.match(rejected.stored.outcome, /could not reproduce/);
    assert.equal(git(origin, "branch", "--list", `qa/demo/m${n}-1`), "");
  }
});

test("with the managed Git hooks, evidence a hook refuses or rewrites is captured again, and the first capture stays as it was", { skip: !process.env.T3_TEST_HOOKS }, async () => {
  history.journal.clear();
  await check(6);
  verify(6);
  assert.match(history.journal.get("commit-shots-6-1").reason, /Git changed evidence|trailing whitespace/i);
  assert.equal(readFileSync(join(folder(6), "export.txt"), "utf8"), "export  \n");
  assert.ok(sessions.has("qa-6-1-recapture"));
  await stopStands("run6").run();
});

test("a new capture checks every worktree again before its session starts", async () => {
  history.journal.clear();
  T3.step = Object.assign((name, options, body) => {
    if (name === "qa-start-7-1-recapture") writeFileSync(join(root, "dirty"), "");
    return step(name, options, body);
  }, { try: step.try });
  await assert.rejects(check(7), /Expected a clean epic/);
  assert.ok(!sessions.has("qa-7-1-recapture"));
  T3.step = step;
  rmSync(join(root, "dirty"));
  await stopStands("run7").run();
});

test("the delivery above stopped QA's stand: a start that exits 75 at the preview pins the retry too, which refuses a branch that moved during the question", async () => {
  history.journal.clear();
  const count = sessions.size;
  writeFileSync(join(tmp, "blocked"), "");
  const c = context(3);
  c.input.autoMerge = false;
  const decision = await settle({
    ...c, ...restored, passed: true, fell: false, round: 0,
    publish: () => Effect.succeed(""), status: () => Effect.void,
    asking: (_, spec) => {
      assert.match(spec.why, /stack-up.*75/);
      return Effect.succeed({ value: { choice: "again" } });
    },
  }).run();
  assert.equal(decision.choice, "again");
  git(root, "commit", "--allow-empty", "-qm", "test: move the branch during the question");
  await assert.rejects(checkOf(c, {}, stored, null, { ...restored.next, pinned: decision.pinned }).run(), /Expected a clean epic/);
  assert.equal(sessions.size, count);
});

test("a check paused after the configuration of its stand does not reach the script once an unreviewed commit is there", async () => {
  history.journal.clear();
  T3.step = Object.assign((name, options, body) =>
    name === "stand-up-4-1" ? Effect.fail(new Error("paused")) : step(name, options, body), { try: step.try });
  const fourth = { ...stored, repos: [{ repo: "root", head: git(root, "rev-parse", "HEAD") }] };
  const again = () => history.run(checkOf(context(4), {}, fourth));
  await assert.rejects(again(), /paused/);
  assert.ok(history.journal.has("stack-4-1"));
  T3.step = step;
  git(root, "commit", "--allow-empty", "-qm", "test: new commit while paused");
  await assert.rejects(again(), /Expected a clean epic/);
  assert.ok(!records.has("stands/run4/demo"));
});

test("the result of QA holds one check per planned id, each with an evidence file of its own under the folder and within 500 KiB", async () => {
  const result = qaResult([{ id: "A" }, { id: "B" }], tmp);
  const validateChecks = (checks) => validate(result, { report: "", checks });
  const blocked = { id: "B", expected: "Import", seen: "No address", state: "blocked", shot: "", bytes: 0 };
  for (const checks of [[], [pass], [pass, pass], [pass, { ...blocked, id: "C" }]])
    assert.match(validateChecks(checks), /per planned id/);
  assert.equal(validateChecks([pass, blocked]), true);
  assert.equal(validateChecks([{ ...blocked, id: "A" }, blocked]), true);
  assert.equal(validateChecks([pass, { ...pass, id: "B", shot: "b.txt" }]), true);
  for (const shot of ["a.txt", "./a.txt", "sub/../a.txt", join(tmp, "a.txt")])
    assert.match(validateChecks([pass, { ...pass, id: "B", shot }]), /separate evidence file/);
  assert.match(validateChecks([pass, { ...blocked, state: "fail" }]), /under/);
  assert.match(validateChecks([{ ...pass, bytes: 501 * 1024 }, blocked]), /500 KiB/);
  await assert.rejects(evidence(tmp, [{ ...pass, shot: "missing.txt" }]).run(), /ENOENT/);
  writeFileSync(join(tmp, "large.png"), Buffer.alloc(501 * 1024));
  await assert.rejects(evidence(tmp, [{ ...pass, shot: "large.png" }]).run(), /exceeds 500 KiB/);
});

test("evidence that changed after it was read is not committed", async () => {
  const output = join(tmp, "a.txt");
  const text = "output   \nwas  ";
  writeFileSync(output, text);
  const hashes = await evidence(tmp, [{ ...pass, bytes: text.length }]).run();
  writeFileSync(output, "different");
  await assert.rejects(commitEvidence("test", tmp, hashes, "qa/demo/m4").run(), /original changed/);
});
