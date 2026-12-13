// QA files go through git commit and push. A retry replays T3's journal, including the QA verdict.
import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mock } from "node:test";
import { fakeStep, records } from "./test-runtime.mjs";

const tmp = mkdtempSync(join(tmpdir(), "qa-"));
const root = join(tmp, "o", "product");
const origin = join(tmp, "o", "product.git");
const url = "https://github.com/o/product";
const { execFile, execFileSync } = childProcess;
const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: "pipe" }).trim();
Object.assign(process.env, {
  HOME: tmp, TMPDIR: tmp, GIT_AUTHOR_NAME: "QA", GIT_AUTHOR_EMAIL: "qa@example.org",
  GIT_COMMITTER_NAME: "QA", GIT_COMMITTER_EMAIL: "qa@example.org",
});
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

const journal = new Map();
const once = (name, _, body) => journal.has(name) ? Effect.succeed(journal.get(name)) : Effect.map(body, (x) => (journal.set(name, x), x));
T3.step = fakeStep(once);
let calls = 0;
T3.agent = {
  try: (name, { brief: folder, returns }) => once(name, {}, Effect.sync(() => {
    calls++;
    writeFileSync(join(folder, "other.txt"), "unrelated\n");
    if (name !== "qa-2-1") writeFileSync(join(folder, "export.txt"), "exported\n");
    const checks = [{ expected: "Export", state: "pass", seen: "Row exported", shot: "export.txt" }];
    assert.match(returns.validate({ checks: [{ shot: "../outside.png" }] }), /under/);
    assert.equal(returns.validate({ checks: [...checks, { shot: "" }] }), true);
    return { outcome: "done", value: { report: "Checked CSV", checks } };
  })),
};
const { stopStands } = await import("./program-stack.mjs");
const { settle } = await import("./program-merge.mjs");
const { checkOf } = await import("./program-stand.mjs");

try {
  git(tmp, "init", "--bare", "-q", origin);
  const branch = "epic/demo";
  git(tmp, "init", "-qb", branch, root);
  git(root, "remote", "add", "origin", origin);
  git(root, "commit", "-qm", "test: base", "--allow-empty");
  git(root, "branch", "program/demo");
  const scripts = [
    { name: "ci", command: "true" },
    { name: "stack-up", command: 'test ! -f "$TMPDIR/blocked" || exit 75; mkdir -p "$EPIC_EVIDENCE" && echo up >> "$TMPDIR/events"' },
    { name: "stack-down", command: 'echo down >> "$TMPDIR/events"' },
  ];
  writeFileSync(join(root, "t3.json"), JSON.stringify({ scripts }) + "\n");
  git(root, "add", "t3.json");
  git(root, "commit", "-qm", "test: prepare stand");
  const stored = { branch, disposition: "passed", repos: [{ repo: "root", path: root, head: git(root, "rev-parse", "HEAD") }] };
  const context = (n) => ({
    input: { root }, branch: "program/demo", id: "demo", run: { id: `run${n}` }, n, m: `m${n}`, prompts: { qa: "{{evidence}}" },
    issue: `${url}/issues/1`, ticket: `${url}/issues/2`, milestone: { title: "CSV", qa: true },
    setup: { places: { root }, repos: {} }, heads: [], shows: [],
  });
  const check = (n) => checkOf(context(n), {}, stored).run();
  const folder = (n) => join(tmp, "epic-demo", `${n}-1`);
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

  journal.clear();
  await assert.rejects(check(2), /ENOENT.*export\.txt/);
  assert.equal(records.has("stands/run2/demo"), false);
  assert.equal(existsSync(join(folder(2), ".git")), false);
  assert.equal(git(origin, "branch", "--list", "qa/demo/m2-1"), "");
  writeFileSync(join(folder(2), "export.txt"), "exported\n");
  assert.equal((await check(2)).shown, null);
  verify(2);

  journal.clear();
  git(root, "remote", "set-url", "origin", join(tmp, "o", "missing.git"));
  await assert.rejects(check(3), /git push.*missing\.git/);
  assert.equal(records.has("stands/run3/demo"), false);
  const saved = git(folder(3), "rev-parse", "HEAD");
  git(folder(3), "config", "push.followTags", "true");
  git(folder(3), "tag", "-am", "local", "local");
  writeFileSync(join(folder(3), "export.txt"), "changed after QA\n");
  git(root, "remote", "set-url", "origin", origin);
  const restored = await check(3);
  assert.equal(restored.shown, null);
  verify(3);
  assert.equal(git(origin, "rev-parse", "qa/demo/m3-1"), saved);
  assert.equal(git(origin, "tag"), "");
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
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
