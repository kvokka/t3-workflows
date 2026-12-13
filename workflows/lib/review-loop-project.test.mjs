// A standalone loop reads committed gates and can use the checks of a separate root.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fakeAgent, git, records } from "./test-runtime.mjs";

const tmp = mkdtempSync(join(tmpdir(), "loop-project-"));
process.env.HOME = process.env.TMPDIR = tmp;
process.env.PATH = tmp + ":" + process.env.PATH;
const project = join(tmp, "o/worker");
const root = join(tmp, "o/root");
const write = (cwd, name, text) => writeFileSync(join(cwd, name), text);
const commit = (cwd) => {
  git(cwd, "add", ".");
  git(cwd, "commit", "-qm", "test: configure checks");
  return git(cwd, "rev-parse", "HEAD");
};
const scripts = (cwd, ...scripts) => write(cwd, "t3.json", JSON.stringify({ scripts }));
const calls = [];
let code;
let review;
T3.agent = fakeAgent((name, { brief }) => {
  calls.push(name);
  if (name.startsWith("reviewer")) review = brief;
  if (!name.startsWith("coder")) assert.doesNotMatch(brief, /git clone --shared|Export EPIC_ROOT/);
  const value = name.startsWith("coder") ? { status: "done", report: "ready", observations: [], ...code(brief) }
    : name.startsWith("reviewer") ? { score: 9, findings: [], review: "done", observations: [] } : "summary";
  return { outcome: "done", value };
});
T3.stop = (reason) => Effect.fail(new Error(reason));
const loop = (await import("../review-loop.mjs")).default;
const run = async (id, options, coder = () => ({})) => {
  calls.length = 0;
  review = undefined;
  code = coder;
  const input = { project, task: "Do work", ciCycles: 1, ...options };
  try {
    return await loop.body(input, { id }).run();
  } finally {
    await loop.onEnd(input, { id, outcome: "completed" }).run();
  }
};
try {
  writeFileSync(join(tmp, "mise"), "#!/bin/sh\necho '{}'\n", { mode: 0o755 });
  writeFileSync(join(tmp, "t3"), `#!/bin/sh
test "$*" = "workflow show member --json" || exit 1
echo '{"run":{"workflow":"review-loop","status":"completed"},"steps":[]}'`, { mode: 0o755 });
  for (const cwd of [root, project]) {
    mkdirSync(cwd, { recursive: true });
    git(cwd, "init", "-qb", "main");
    git(cwd, "config", "user.name", "t");
    git(cwd, "config", "user.email", "t@example.org");
  }
  write(project, ".gitignore", "t3.json\n");
  scripts(project, { name: "ci", command: "true" });
  commit(project);
  await assert.rejects(run("ignored"), /No CI command.*t3.json.*pass "ci"/s);
  assert.deepEqual(calls, []);
  assert.equal((await run("override", { ci: 'echo once >> "$HOME/override"' })).disposition, "passed");
  assert.equal(readFileSync(join(tmp, "override"), "utf8"), "once\n");
  // The coder can wait for a slot after setup.
  const { within } = T3;
  T3.within = (pool, options, run) => {
    if (pool === "loop-session") git(project, "switch", "-qc", "personal-work");
    return within(pool, options, run);
  };
  await assert.rejects(run("waiting", { ci: "true" }), /Expected main.*personal-work/);
  assert.deepEqual(calls, []);
  T3.within = within;
  git(project, "switch", "-q", "main");
  // A replacement root commit can still have the right branch and pass every command.
  await assert.rejects(run("amend", { ci: "true" }, () => {
    git(project, "commit", "--amend", "--allow-empty", "-qm", "rewrite base");
  }), /does not descend/);
  assert.ok(!calls.includes("reviewer-1"));
  for (const where of ["gate", "check"]) {
    const switchBranch = "git switch -qc moved-" + where;
    await assert.rejects(run(where, { ci: where === "gate" ? switchBranch : "true" }, () => ({
      checks: [
        ...(where === "check" ? [{ command: switchBranch, why: "change branch" }] : []),
        { command: 'touch "$HOME/unexpected"', why: "must not run" },
      ],
    })), /Expected main.*moved-/);
    assert.throws(() => readFileSync(join(tmp, "unexpected")), { code: "ENOENT" });
    git(project, "switch", "-q", "main");
  }
  write(project, ".gitignore", "");
  commit(project);
  await assert.rejects(run("removed", {}, () => {
    git(project, "rm", "--cached", "t3.json");
    write(project, ".gitignore", "t3.json\n");
    commit(project);
  }), /No CI command.*t3.json/s);
  assert.deepEqual(calls, ["coder-1", "summary"]);

  write(root, "epic.json", '{"repos":{"root":{"path":"."},"worker":{"path":"../worker"}}}');
  write(root, "check", "exit 0");
  const head = commit(root);
  write(root, "check", "exit 9");
  write(root, "epic.json", '{"repos":{"root":{"path":"."}}}');
  const unrelated = commit(root);
  const verify = `test "$EPIC_ROOT_SHA" = "${head}" && test "$(git -C "$EPIC_ROOT" rev-parse HEAD)" = "$EPIC_ROOT_SHA" && sh "$EPIC_ROOT/check"`;
  write(project, ".gitignore", "");
  write(project, "source", "dirty");
  scripts(project, { name: "ci", command: "exit 1" });
  commit(project);
  const worktree = join(tmp, "o/linked");
  git(project, "worktree", "add", "-qb", "work", worktree);
  scripts(worktree, { name: "ci", command: verify }, {
    name: "ci-fix", command: `${verify} && { grep -q clean source || { echo clean >source && git add source; }; }`,
  });
  commit(worktree);
  git(project, "config", "core.hooksPath", tmp);
  writeFileSync(join(tmp, "pre-commit"), `#!/bin/sh
unset $(git rev-parse --local-env-vars)
${verify} && echo "$EPIC_ROOT_SHA" >> "$HOME/hooks"`, { mode: 0o755 });
  for (const [invalid, error] of [[unrelated, /is not a member/], ["HEAD", /full root commit SHA/], ["0".repeat(40), /names no commit/]]) {
    await assert.rejects(run("missing", { worktree, shared: { root, head: invalid } }), error);
    assert.deepEqual(calls, []);
  }
  const shared = { root, head };
  const result = await run("member", { worktree, shared }, (brief) => {
    assert.ok(brief.includes(root) && brief.includes(`EPIC_ROOT_SHA=${head}`));
    return { checks: [{ command: `${verify} && echo "$EPIC_ROOT_SHA" > "$HOME/request"`, why: "shared" }] };
  });
  assert.equal(result.disposition, "passed");
  assert.equal(result.rootHead, head);
  assert.ok(review.includes(`\`${root}\` at \`${head}\``));
  assert.deepEqual(records.get("review-loop/runs/member").shared, shared);
  assert.equal(git(worktree, "show", "HEAD:source"), "clean");
  for (const name of ["hooks", "request"]) assert.equal(readFileSync(join(tmp, name), "utf8"), head + "\n");
  assert.equal((await run("more", { worktree, continue: "member" })).rootHead, head);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
