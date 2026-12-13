// QA files go through git commit and push. A retry replays T3's journal, including the QA verdict.
import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { copyFileSync, chmodSync, mkdirSync, symlinkSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mock } from "node:test";
import { fromText } from "./step.mjs";
import { git, replay, records, validate } from "./test-runtime.mjs";

const tmp = mkdtempSync(join(tmpdir(), "qa-"));
const root = join(tmp, "o", "product");
const origin = join(tmp, "o", "product.git");
const url = "https://github.com/o/product";
const { execFile } = childProcess;
Object.assign(process.env, {
  HOME: tmp, TMPDIR: join(tmp, "tmp"), XDG_CONFIG_HOME: join(tmp, ".config"), GIT_CONFIG_GLOBAL: join(tmp, ".gitconfig"), GIT_AUTHOR_NAME: "QA", GIT_AUTHOR_EMAIL: "qa@example.org",
  GIT_COMMITTER_NAME: "QA", GIT_COMMITTER_EMAIL: "qa@example.org",
});
mkdirSync(process.env.TMPDIR);
const comments = [];
mock.method(childProcess, "execFile", (file, args, options, done) => {
  if (file === "git" || file === "timeout") return execFile(file, args, options, done);
  assert.equal(file, "gh");
  if (args[0] === "api") {
    const resource = { comments: { nodes: comments, pageInfo: { hasNextPage: false } } };
    return done(null, JSON.stringify({ data: { resource } }), "");
  }
  assert.deepEqual(args.slice(0, 2), ["issue", "comment"]);
  comments.push({ body: args.at(-1), viewerDidAuthor: true, url: "comment" });
  done(null, "comment", "");
});
syncBuiltinESMExports();

const history = replay();
let calls = 0;
T3.agent = history.agent((name, { brief: folder, returns }) => {
  calls++;
  writeFileSync(join(folder, "other.txt"), "unrelated\n");
  if (name !== "qa-2-1") writeFileSync(join(folder, "export.txt"), "exported\n");
  const checks = [{ id: "export", expected: "Export", state: "pass", seen: "Row exported", shot: "export.txt", bytes: 9 }];
  for (const shot of ["../outside.png", "", ".git/hook", "sub/.pre-commit-config.yaml"])
    assert.match(validate(returns, { report: "", checks: [{ ...checks[0], shot }] }), /under/);
  assert.equal(validate(returns, { report: "", checks }), true);
  return { outcome: "done", value: { report: "Checked CSV", checks } };
});
const { stopStands } = await import("./program-stack.mjs");
const { settle } = await import("./program-merge.mjs");
const { checkOf } = await import("./program-stand.mjs");

try {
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
  }
  git(tmp, "init", "--bare", "-q", origin);
  const branch = "epic/demo";
  git(tmp, "init", "-qb", branch, root);
  git(root, "remote", "add", "origin", origin);
  git(root, "commit", "-qm", "test: base", "--allow-empty");
  git(root, "branch", "program/demo");
  const scripts = [
    { name: "ci", command: "true" },
    { name: "stack-up", command: 'test ! -f "$HOME/blocked" || exit 75; mkdir -p "$EPIC_EVIDENCE" && echo up >> "$HOME/events"' },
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
    assert.equal(calls, n);
  };

  assert.equal((await check(1)).failed, false);
  verify(1);
  await stopStands("run1").run();

  history.journal.clear();
  await assert.rejects(check(2), /ENOENT.*export\.txt/);
  assert.equal(records.has("stands/run2/demo"), false);
  assert.equal(existsSync(join(folder(2), ".git")), false);
  assert.equal(git(origin, "branch", "--list", "qa/demo/m2-1"), "");
  writeFileSync(join(folder(2), "export.txt"), "exported\n");
  assert.equal((await check(2)).shown, null);
  verify(2);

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
  const restored = await check(3);
  assert.equal(restored.shown, null);
  verify(3);
  assert.equal(git(origin, "rev-parse", "qa/demo/m3-1"), saved);
  assert.equal(git(origin, "tag"), "");
  assert.equal(existsSync(path), false);
  assert.equal(readFileSync(join(tmp, "events"), "utf8"), "up\ndown\n".repeat(3));

  // Delivery stopped the QA stand. Exit 75 on the subsequent preview must pin the retry too.
  writeFileSync(join(tmp, "blocked"), "");
  const c = context(3);
  c.input.autoMerge = false;
  c.issue = c.ticket = null;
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
  assert.equal(calls, 3);

  // Pause after heads. An unreviewed commit must not get as far as the script on replay.
  history.journal.clear();
  const { step } = T3;
  T3.step = Object.assign((name, options, body) =>
    name === "stand-up-4-1" ? Effect.fail(new Error("paused")) : step(name, options, body), { try: step.try });
  const fourth = { ...stored, repos: [{ repo: "root", head: git(root, "rev-parse", "HEAD") }] };
  const again = () => history.run(checkOf(context(4), {}, fourth));
  await assert.rejects(again(), /paused/);
  assert.ok(history.journal.has("heads-4-1"));
  T3.step = step;
  git(root, "commit", "--allow-empty", "-qm", "test: new commit while paused");
  await assert.rejects(again(), /Expected a clean epic/);
  assert.ok(!records.has("stands/run4/demo"));

  const { qaResult, evidence, commitEvidence } = await import("./program-evidence.mjs");
  const result = qaResult([{ id: "A" }, { id: "B" }], tmp, true);
  const validateChecks = (checks) => validate(result, { report: "", checks });
  const pass = { id: "A", expected: "Export", seen: "CSV", state: "pass", shot: "a.txt", bytes: 15 };
  const blocked = { id: "B", expected: "Import", seen: "No address", state: "blocked", shot: "", bytes: 0 };
  for (const checks of [[], [pass], [pass, pass], [pass, { ...blocked, id: "C" }]])
    assert.match(validateChecks(checks), /per planned id/);
  assert.equal(validateChecks([pass, blocked]), true);
  assert.match(validateChecks([pass, { ...blocked, state: "fail" }]), /under/);
  assert.match(validateChecks([{ ...pass, bytes: 501 * 1024 }, blocked]), /500 KiB/);
  await assert.rejects(evidence(tmp, [{ ...pass, shot: "missing.txt" }], false).run(), /ENOENT/);
  writeFileSync(join(tmp, "large.png"), Buffer.alloc(501 * 1024));
  await assert.rejects(evidence(tmp, [{ ...pass, shot: "large.png" }], true).run(), /exceeds 500 KiB/);

  const output = join(tmp, "a.txt");
  const text = "output   \nwas  ";
  writeFileSync(output, text);
  const hashes = await evidence(tmp, [{ ...pass, bytes: text.length }], true).run();
  if (process.env.T3_TEST_HOOKS) {
    await assert.rejects(commitEvidence("test", tmp, hashes, "qa/demo/m4").run(), /Git changed QA evidence|trailing whitespace/i);
    assert.equal(readFileSync(output, "utf8"), text);
  }
  writeFileSync(output, "different");
  await assert.rejects(commitEvidence("test", tmp, hashes, "qa/demo/m4").run(), /original changed/);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
