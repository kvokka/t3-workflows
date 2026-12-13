// The evidence a round keeps, with a temporary project and no T3 server.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import "./test-runtime.mjs";

const { budgetsOf, checkedGate, checksOf, ciOf, ciOfProject } = await import("./review-loop-ci.mjs");
const root = mkdtempSync(join(tmpdir(), "review-loop-ci-"));
const worktree = join(root, "o", "repo");
const logs = join(root, "logs");
const options = { logs, setup: { worktree }, budgets: { ci: 30 } };
const git = (...args) => execFileSync("git", args, { cwd: worktree, stdio: "pipe" });
const tool = (name, body) => writeFileSync(join(root, name), "#!/bin/sh\n" + body, { mode: 0o755 });
const path = process.env.PATH;
try {
  mkdirSync(worktree, { recursive: true });
  process.env.HOME = root;
  process.env.PATH = root + ":" + path;
  tool("mise", "echo '{}'");
  assert.deepEqual(await budgetsOf(worktree).run(), { ci: 300, test: 20 });
  tool("mise", `echo '{"CI_BUDGET_SECONDS":"900"}'`);
  assert.deepEqual(await budgetsOf(worktree).run(), { ci: 900, test: 20 });
  tool("mise", "echo 'project config unreadable' >&2; exit 7");
  await assert.rejects(budgetsOf(worktree).run(), /mise env --json exited 7: project config unreadable/);

  tool("mise", "echo malformed");
  await assert.rejects(budgetsOf(worktree).run(), /mise env --json:.*JSON/s);

  git("init", "-q");
  git("config", "user.email", "test@example.org");
  git("config", "user.name", "Test");
  git("config", "core.hooksPath", "/dev/null");
  const scriptFile = join(worktree, "t3.json");
  const projectGate = (source) => {
    writeFileSync(scriptFile, typeof source === "string" ? source : JSON.stringify({ scripts: source }));
    git("add", "t3.json");
    git("commit", "-qm", "test: configure scripts");
    return ciOfProject(worktree).run();
  };
  await assert.rejects(projectGate([]), /no script named ci.*pass "ci"/);
  await assert.rejects(projectGate("{"), /No CI command.*JSON.*pass "ci"/);
  const gate = { name: "ci", command: "make check" };
  assert.deepEqual(await projectGate([gate]), { ci: "make check" });
  for (const scripts of [
    [gate, gate], [{ ...gate, command: "  " }], [gate, { name: "ci-fix", command: "" }],
    [{ ...gate, runOnWorktreeCreate: true }], [{ ...gate, runOnWorktreeCreate: "false" }],
  ]) await assert.rejects(projectGate(scripts), /duplicate script|nonblank command|worktree creation|boolean/);
  assert.deepEqual(await projectGate([gate, { name: "ci-fix", command: "fix" }]), { ci: "make check", fix: "fix" });

  writeFileSync(join(worktree, "tracked"), "needs formatting\n");
  git("add", ".");
  git("commit", "-qm", "base");
  const fixture = join(worktree, "fixture");
  writeFileSync(fixture, "baseline");
  git("add", "fixture");
  git("commit", "-qm", "fixture");
  const ci = 'test -z "$(git status --porcelain)" && git show HEAD:tracked | grep -q formatted && echo "test passed"';
  const fix = 'if grep -q needs tracked; then echo formatted > tracked && git add -- tracked; fi';
  writeFileSync(scriptFile, JSON.stringify({ scripts: [{ name: "ci", command: ci }, { name: "ci-fix", command: fix }] }));
  git("add", "t3.json");
  git("commit", "-qm", "configure gate");
  const original = git("rev-parse", "HEAD").toString().trim();
  tool("tail", 'echo "$2" > "$HOME/read-size"; PATH="${PATH#*:}" exec tail "$@"');
  const result = await ciOf(1, { ...options, ci, fix }).run();
  assert.equal(readFileSync(join(root, "read-size"), "utf8"), "1\n");
  const lost = await ciOf(1, { ...options, ci: 'rm "$0"' }).run();
  assert.equal(lost.unreadable, true);
  assert.match(lost.excerpt, /tail exited 1:.*No such file/);
  rmSync(join(root, "tail"));
  assert.equal(result.code, 0);
  assert.equal(result.stable, true);
  assert.equal(result.branch, git("branch", "--show-current").toString().trim());
  assert.equal(result.head, git("rev-parse", "HEAD").toString().trim());
  assert.notEqual(result.head, original);
  assert.deepEqual(result.previous.map((p) => p.head), [original, result.head]);
  assert.equal(readFileSync(result.log, "utf8"), "test passed\n");

  writeFileSync(scriptFile, JSON.stringify({ scripts: [{ name: "ci", command: "true" }] }));
  await assert.rejects(ciOfProject(worktree, result.head).run(), /Working files differ.*t3.json/);
  git("restore", "t3.json");

  // A test may partially overwrite a fixture or even stage it. No exit status authorizes a commit.
  for (const command of ["printf partial >fixture; exit 9", "printf partial >fixture; git add fixture", "printf partial >fixture"]) {
    const failed = await ciOf(5, { ...options, ci: command, fix }).run();
    assert.equal(failed.code, command.endsWith("9") ? 9 : 0);
    assert.equal(failed.stable, false);
    assert.equal(git("rev-parse", "HEAD").toString().trim(), result.head);
    assert.match(failed.excerpt, /fixture/);
    assert.equal(git("show", "HEAD:fixture").toString(), "baseline");
    assert.equal(readFileSync(fixture, "utf8"), "partial");
    git("restore", "--staged", "--worktree", "fixture");
  }
  for (const command of ["printf partial >fixture", "echo x >>fixture; git add fixture; exit 8",
    "echo x >>fixture; git add fixture; echo other >>tracked", "git rm fixture"]) {
    const failed = await ciOf(6, { ...options, ci: "touch should-not-run", fix: command }).run();
    assert.equal(failed.stable, false);
    assert.equal(failed.phase, "ci-fix");
    git("restore", "--staged", "--worktree", "fixture", "tracked");
    assert.equal(git("status", "--porcelain").length, 0);
  }
  const stageError = await ciOf(9, { ...options, ci, fix: "git add -- absent-file" }).run();
  assert.equal(stageError.phase, "ci-fix");
  assert.notEqual(stageError.code, 0);
  assert.match(stageError.excerpt, /absent-file/);

  git("config", "core.hooksPath", root);
  tool("pre-commit", "echo refused >&2; exit 1");
  const refused = await ciOf(7, { ...options, ci, fix: "echo edit >>fixture && git add fixture" }).run();
  assert.equal(refused.stable, false);
  assert.match(refused.excerpt, /Git exited 1:.*refused/s);
  assert.equal(git("rev-parse", "HEAD").toString().trim(), result.head);
  git("restore", "--staged", "--worktree", "fixture");
  git("config", "core.hooksPath", "/dev/null");

  git("config", "status.showUntrackedFiles", "no");
  assert.equal((await ciOf(8, { ...options, ci: "touch unexpected" }).run()).stable, false);
  rmSync(join(worktree, "unexpected"));
  const before = git("rev-parse", "HEAD").toString().trim();
  const moved = await ciOf(2, { ...options, ci: 'git commit --allow-empty -qm moved' }).run();
  assert.equal(moved.head, before);
  assert.equal(moved.stable, false);
  writeFileSync(join(worktree, "tracked"), "dirty\n");
  const dirty = await ciOf(3, { ...options, ci: "true" }).run();
  assert.equal(dirty.stable, false);
  git("restore", "tracked");

  const requests = ["exit 124", "exit 137", 'rm "$0"', "touch unexpected"].map((command) => ({ command, why: command }));
  const [first, second, missing, skipped] = await checksOf(1, requests, options).run();
  assert.deepEqual([first.code, second.code], [124, 137]);
  assert.equal(first.timedOut, false);
  assert.equal(second.timedOut, false);
  assert.equal(missing.unreadable, true);
  assert.ok(missing.excerpt.includes(missing.log));
  assert.match(missing.excerpt, /tail exited 1:.*No such file/);
  assert.match(skipped.skipped, /3 runs per session/);
  assert.equal(skipped.command, "touch unexpected");
  assert.equal(git("status", "--porcelain").length, 0);
  assert.equal(first.head, git("rev-parse", "HEAD").toString().trim());
  assert.equal(first.stable, true);

  const [changed, next] = await checksOf(2, [
    { command: "git commit --allow-empty -qm changed", why: "checkout moved" },
    { command: "true", why: "another revision" },
  ], options).run();
  assert.equal(changed.head, first.head);
  assert.equal(changed.stable, false);
  assert.notEqual(next.head, changed.head);
  assert.equal(next.stable, true);

  // A hook may replace the whole gate while committing a fix.
  const branch = git("branch", "--show-current").toString().trim();
  git("config", "core.hooksPath", root);
  tool("pre-commit", `echo '{"scripts":[{"name":"ci","command":"exit 7"}]}' > t3.json && git add t3.json`);
  const updated = await ciOf(10, { ...options, ci: "exit 0", fix: "echo edit >>tracked && git add tracked" }).run();
  assert.equal(updated.ci, "exit 7");
  assert.equal(updated.code, 7);
  assert.equal(updated.stable, true);
  assert.equal((await ciOf(11, { ...options, ci: "exit 3" }).run()).code, 3);
  git("config", "core.hooksPath", "/dev/null");
  const switched = await ciOf(12, { ...options, ci: "git switch -qc same-head" }).run();
  assert.equal(switched.stable, false);
  assert.equal(switched.head, updated.head);
  git("switch", branch);

  // A green build leaves no proof. Even a recorded result for the same commit on a different branch is unusable.
  const { finalGate } = await import("./program-completion.mjs");
  tool("mise", "echo '{}'");
  const program = "program/a";
  const milestone = "milestone/a-m1";
  git("switch", "-qc", program);
  git("switch", "-qc", milestone);
  writeFileSync(scriptFile, JSON.stringify({ scripts: [{ name: "ci", command: `test "$(git branch --show-current)" = "${milestone}"` }] }));
  git("commit", "-qam", "test: branch-specific CI");
  const checked = await ciOf(13, { ...options, project: true, setup: { worktree, branch: milestone } }).run();
  assert.equal(checked.code, 0);
  assert.equal(await checkedGate(worktree, milestone).get.run(), null);
  await checkedGate(worktree, "program/other").set({ head: checked.head, ci: checked.ci, log: checked.log }).run();
  git("switch", "-q", program);
  git("merge", "--ff-only", milestone);
  const heads = { root: checked.head };
  const final = await finalGate({
    branch: program, input: { root: worktree }, run: { id: "final" }, setup: { worktree, places: { root: worktree }, bases: heads },
  }, { heads }, "goal-ci").run();
  assert.equal(final.outcome, "failed");
  assert.match(final.reason, /Root CI.*failed .*exit 1/);
  git("switch", branch);

  // Both phases see the root of their wave, even when a parallel loop has replaced its gate.
  const rulesRoot = join(root, "o", "system");
  git("init", "-q", rulesRoot);
  const common = (code) => {
    writeFileSync(join(rulesRoot, "check"), `exit ${code}`);
    git("-C", rulesRoot, "add", "check");
    git("-C", rulesRoot, "-c", "user.name=t", "-c", "user.email=t@example.org", "commit", "-qm", "test: shared gate");
    return git("-C", rulesRoot, "rev-parse", "HEAD").toString().trim();
  };
  const firstWave = common(8);
  const queued = { ROOT_URL: rulesRoot, MEMBER_SHA: git("rev-parse", "HEAD").toString().trim(), EPIC_ROOT_SHA: firstWave };
  const secondWave = common(0);
  const shared = (rootHead) => ciOf(13, {
    ...options, epic: { repo: "worker", rulesRoot, rootHead },
    fix: 'test "$(git -C "$EPIC_ROOT" rev-parse HEAD)" = "$EPIC_ROOT_SHA"',
    ci: 'sh "$EPIC_ROOT/check"',
  }).run();
  const firstAttempt = await shared(firstWave);
  assert.equal(firstAttempt.rootHead, firstWave);
  assert.equal(firstAttempt.code, 8);
  assert.equal((await shared(secondWave)).code, 0);

  // Execute the hosted job example after the root branch moved. Only the queued SHA was red.
  const gates = readFileSync(new URL("../../../dot_claude/skills/project-bootstrap/gates.md", import.meta.url), "utf8");
  const job = /## Shared checks[^]*?^```sh\n([^]*?)^```$/m.exec(gates)[1];
  const hosted = (overrides) => spawnSync("sh", ["-c", job], {
    cwd: worktree, env: { ...process.env, ...queued, ...overrides }, encoding: "utf8",
  });
  tool("mise", 'test "$1 $2" = "run ci" && sh "$EPIC_ROOT/check"');
  const delayed = hosted();
  assert.equal(delayed.status, 8, delayed.stderr);
  assert.equal(delayed.stdout.trim(), `member=${queued.MEMBER_SHA} root=${firstWave}`);
  assert.equal(hosted({ EPIC_ROOT_SHA: secondWave }).status, 0);
  for (const invalid of [{ EPIC_ROOT_SHA: "" }, { EPIC_ROOT_SHA: "HEAD" }, { EPIC_ROOT_SHA: secondWave, MEMBER_SHA: firstWave }])
    assert.notEqual(hosted(invalid).status, 0);
  for (const [dir, file] of [[".", "fixture"], ["$EPIC_ROOT", "check"]]) {
    for (const edit of [`echo changed >${file}`, `echo changed >${file} && git add ${file}`, "touch untracked"]) {
      tool("mise", `set -e\ncd "${dir}"\n${edit}\necho modified`);
      const changed = hosted({ EPIC_ROOT_SHA: secondWave });
      assert.match(changed.stdout, /modified/, changed.stderr);
      assert.notEqual(changed.status, 0, `${dir}: ${edit}`);
      if (dir === ".") {
        const dirty = hosted({ EPIC_ROOT_SHA: secondWave });
        assert.notEqual(dirty.status, 0);
        assert.equal(dirty.stdout, ""); // refuse a dirty member before CI
        git("restore", "--staged", "--worktree", file);
        rmSync(join(worktree, "untracked"), { force: true });
      }
    }
  }

  // Git exports its own index to hooks. Clear local Git variables before reading the other repository.
  const linked = join(root, "o", "linked");
  const linkedBranch = "program/linked";
  git("worktree", "add", "-qb", linkedBranch, linked);
  const verify = `test "$EPIC_ROOT_SHA" = "${firstWave}" && test "$(git -C "$EPIC_ROOT" rev-parse HEAD)" = "$EPIC_ROOT_SHA"`;
  const stage = `${verify} && { grep -q formatted fixture || { echo formatted >fixture && git add fixture; }; }`;
  writeFileSync(join(linked, "t3.json"), JSON.stringify({ scripts: [
    { name: "ci", command: verify }, { name: "ci-fix", command: stage },
  ] }));
  git("-C", linked, "add", "t3.json");
  git("-C", linked, "commit", "-qm", "test: configure shared checks");
  tool("pre-commit", `unset $(git rev-parse --local-env-vars)\n${verify} && echo "$EPIC_ROOT_SHA" > "${root}/hook-sha"`);
  git("config", "core.hooksPath", root);
  const pinned = { ...options, setup: { worktree: linked, branch: linkedBranch, shared: { root: rulesRoot, head: firstWave } } };
  assert.throws(() => git("-C", linked, "commit", "--allow-empty", "-qm", "test: missing root"));
  const fixed = await ciOf(14, { ...pinned, project: true }).run();
  assert.equal(fixed.phase, "ci", fixed.excerpt);
  assert.equal(fixed.code, 0);
  assert.equal(fixed.previous.length, 2);
  assert.equal(readFileSync(join(root, "hook-sha"), "utf8").trim(), firstWave);
  assert.equal(git("-C", linked, "show", "HEAD:fixture").toString(), "formatted\n");
  const [requested] = await checksOf(14, [{ command: verify, why: "same shared checks" }], pinned).run();
  assert.equal(requested.code, 0);

  // A formatter, commit hook or the gate itself can edit the snapshot without moving its HEAD.
  const proof = checkedGate(linked, linkedBranch);
  const saved = (await proof.get.run()).value;
  assert.equal(saved.rootHead, firstWave);
  const replace = 'echo "exit 0" > "$EPIC_ROOT/check"';
  for (const phase of ["ci-fix", "hook", "ci"]) {
    git("config", "core.hooksPath", "/dev/null");
    const fix = phase === "ci-fix" ? replace : phase === "hook" ? "echo needs >fixture && git add fixture" : "true";
    const ci = phase === "ci" ? replace : 'sh "$EPIC_ROOT/check"';
    writeFileSync(join(linked, "t3.json"), JSON.stringify({ scripts: [{ name: "ci", command: ci }, { name: "ci-fix", command: fix }] }));
    git("-C", linked, "commit", "-qam", "test: gate changes shared files");
    tool("pre-commit", replace);
    git("config", "core.hooksPath", root);
    await proof.set({ ...saved, head: git("-C", linked, "rev-parse", "HEAD").toString().trim(), ci, fix }).run();
    const tampered = await ciOf(15, { ...pinned, project: true }).run();
    assert.equal(tampered.stable, false, phase);
    assert.equal(tampered.phase, phase === "ci" ? "ci" : "ci-fix");
    assert.match(tampered.excerpt, /EPIC_ROOT/);
    assert.equal(await proof.get.run(), null);
  }
  const extra = await checksOf(16, [{ command: replace, why: "formatter" }, { command: "exit 8", why: "follow-up" }], pinned).run();
  assert.equal(extra[0].stable, false);
  assert.match(extra[1].skipped, /EPIC_ROOT/);

  // timeout's signal diagnostic is outside the command log, even when the measured duration rounds to zero.
  tool("timeout", 'printf partial >fixture; echo "timeout: sending signal TERM" >&2; exit 124');
  const stopped = await ciOf(4, { ...options, ci: "true" }).run();
  assert.equal(stopped.timedOut, true);
  assert.equal(git("show", "HEAD:fixture").toString(), "baseline");
  assert.equal(readFileSync(fixture, "utf8"), "partial");
} finally {
  process.env.PATH = path;
  rmSync(root, { recursive: true, force: true });
}
