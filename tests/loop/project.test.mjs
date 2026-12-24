// A standalone loop reads committed gates and can use the checks of a separate root.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, test } from "node:test";
import { fakeAgent, git, records } from "../support/runtime.mjs";
import { sandbox } from "../support/repos.mjs";

const { dir: tmp, cleanup } = sandbox("loop-project");
after(cleanup);
process.env.HOME = tmp;
process.env.TMPDIR = join(tmp, "scratch");
mkdirSync(process.env.TMPDIR);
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
const loop = (await import("../../workflows/review-loop.mjs")).default;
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
writeFileSync(join(tmp, "t3"), `#!/bin/sh
test "$*" = "workflow show member --json" || exit 1
echo '{"run":{"workflow":"review-loop","status":"completed"},"steps":[]}'`, { mode: 0o755 });
for (const cwd of [root, project]) {
  mkdirSync(cwd, { recursive: true });
  git(cwd, "init", "-qb", "main");
  git(cwd, "config", "user.name", "t");
  git(cwd, "config", "user.email", "t@example.org");
}
const worktree = join(tmp, "o/linked");
const cli = fileURLToPath(new URL("../../workflows/bin/check-project.mjs", import.meta.url));
const select = (ref, ...args) => spawnSync(process.execPath, [cli, "--base", ref, "--member", worktree, ...args],
  { cwd: root, encoding: "utf8" });
let head, unrelated, verify, memberHead, shared; // the root and its member, from the scenario that makes them on

test("a gate that git ignores is no gate, and a command the input gives runs in its place", async () => {
  write(project, ".gitignore", "t3.json\n");
  scripts(project, { name: "ci", command: "true" });
  commit(project);
  await assert.rejects(run("ignored"), /No CI command.*t3.json.*pass "ci"/s);
  assert.deepEqual(calls, []);
  assert.equal((await run("override", { ci: 'echo once >> "$HOME/override"' })).disposition, "passed");
  assert.equal(readFileSync(join(tmp, "override"), "utf8"), "once\n");
});

test("a repeated failure costs one retry: changing times, log paths and prose do not grant more", async () => {
  const failing = 'echo attempt >> "$HOME/ci-history"; echo "error: no fonts after $$ms"; exit 8';
  await assert.rejects(run("red", { ci: failing, ciCycles: 15 }, () => ({ report: "attempt " + calls.length })),
    /no progress.*ci.*exit 8.*2\/15.*0\/3/);
  assert.deepEqual(calls, ["coder-1", "coder-2", "summary"]);
  assert.equal(readFileSync(join(tmp, "ci-history"), "utf8"), "attempt\nattempt\n");
  const evidence = records.get("review-loop/runs/red").evidence;
  assert.equal(evidence.length, 2);
  for (const record of evidence) assert.match(readFileSync(/Log in `([^`]+)`/.exec(record)[1], "utf8"), /no fonts/);
  const flaky = 'test -f "$HOME/recovered" || { touch "$HOME/recovered"; exit 8; }';
  assert.equal((await run("retry", { ci: flaky, ciCycles: 2 })).ciCycles, 2);
  assert.deepEqual(calls, ["coder-1", "coder-2", "reviewer-2", "summary"]);
  const changing = 'test -f "$HOME/new" && echo "error: brush" || echo "error: ink"; touch "$HOME/new"; exit 8';
  await assert.rejects(run("different", { ci: changing, ciCycles: 5 }), /no progress.*3\/5/);
  assert.deepEqual(calls, ["coder-1", "coder-2", "coder-3", "summary"]);
});

test("an unchanged green checkpoint survives the loss of its temporary files, a new check still runs, and asking for CI again is no progress", async () => {
  const same = { ci: 'echo painted >> "$HOME/colors"' };
  const checkpoint = await run("green", same, () => {
    if (calls.length === 1) return { status: "ci" };
    if (calls.length === 2) {
      rmSync(process.env.TMPDIR, { recursive: true });
      mkdirSync(process.env.TMPDIR);
      return { status: "ci", checks: [{ command: "echo blue", why: "confirm colour" }] };
    }
    return {};
  });
  assert.equal(checkpoint.ciCycles, 1);
  assert.deepEqual(calls, ["coder-1", "coder-2", "coder-3", "reviewer-3", "summary"]);
  const logs = Array.from(review.matchAll(/Log in `([^`]+)`/g), ([, path]) => path);
  assert.deepEqual(logs.map((path) => readFileSync(path, "utf8")), ["", "blue\n"]);
  assert.equal(readFileSync(join(tmp, "colors"), "utf8"), "painted\n");
  await assert.rejects(run("stuck", same, () => ({ status: "ci" })), /no progress.*green/);
  assert.deepEqual(calls, ["coder-1", "coder-2", "coder-3", "summary"]);
});

test("a branch that changes while the coder waits for a slot stops the run before its session", async () => {
  const { within } = T3;
  T3.within = (pool, options, run) => {
    if (pool === "loop-session") git(project, "switch", "-qc", "personal-work");
    return within(pool, options, run);
  };
  try {
    await assert.rejects(run("waiting", { ci: "true" }), /Expected main.*personal-work/);
    assert.deepEqual(calls, []);
  } finally {
    T3.within = within;
  }
  git(project, "switch", "-q", "main");
});

test("a coder that replaces the base commit stops the run before the review, whatever its branch and checks say", async () => {
  await assert.rejects(run("amend", { ci: "true" }, () => {
    git(project, "commit", "--amend", "--allow-empty", "-qm", "rewrite base");
  }), /does not descend/);
  assert.ok(!calls.includes("reviewer-1"));
});

test("a gate or a requested check that switches the branch stops the run before the next check", async () => {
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
});

test("a gate the coder takes out of the commit ends the run after that round", async () => {
  write(project, ".gitignore", "");
  commit(project);
  await assert.rejects(run("removed", {}, () => {
    git(project, "rm", "--cached", "t3.json");
    write(project, ".gitignore", "t3.json\n");
    commit(project);
  }), /No CI command.*t3.json/s);
  assert.deepEqual(calls, ["coder-1", "summary"]);
});

test("the selection of a member takes a root commit or branch that lists it and a clean worktree", () => {
  write(root, "epic.json", '{"repos":{"root":{"path":"."},"worker":{"path":"../worker"}}}');
  write(root, "check", "exit 0");
  head = commit(root);
  write(root, "check", "exit 9");
  write(root, "epic.json", '{"repos":{"root":{"path":"."}}}');
  unrelated = commit(root);
  verify = `test "$EPIC_ROOT_SHA" = "${head}" && test "$(git -C "$EPIC_ROOT" rev-parse HEAD)" = "$EPIC_ROOT_SHA" && sh "$EPIC_ROOT/check"`;
  write(project, ".gitignore", "");
  write(project, "source", "dirty");
  scripts(project, { name: "ci", command: "exit 1" });
  commit(project);
  git(project, "worktree", "add", "-qb", "work", worktree);
  scripts(worktree, { name: "ci", command: verify }, {
    name: "ci-fix", command: `${verify} && { grep -q clean source || { echo clean >source && git add source; }; }`,
  });
  memberHead = commit(worktree);
  // Neither the shared branch nor its commit exists in the member. The root's main
  // checkout has moved to a map that no longer lists the member.
  git(root, "branch", "rules-v2", head);
  assert.match(select("HEAD").stderr, /is not a member/);
  assert.match(select(head, "--launch", "epic", "--t3").stderr, /Use --member/);
  for (const ref of ["rules-v2", head]) {
    const selected = select(ref);
    assert.equal(selected.status, 0, selected.stderr);
    assert.deepEqual(JSON.parse(selected.stdout), { project, worktree, memberHead, shared: { root, head } });
  }
  scripts(worktree, { name: "ci", command: "changed" });
  assert.match(select(head).stderr, /clean member worktree/);
  git(worktree, "restore", "t3.json");
  assert.equal(select(head, "--ci", verify).status, 0);
});

test("a root that does not list that member, is no full SHA or names no commit stops the run before any session", async () => {
  git(project, "config", "core.hooksPath", tmp);
  writeFileSync(join(tmp, "pre-commit"), `#!/bin/sh
unset $(git rev-parse --local-env-vars)
${verify} && echo "$EPIC_ROOT_SHA" >> "$HOME/hooks"`, { mode: 0o755 });
  for (const [invalid, error] of [[unrelated, /is not a member/], ["HEAD", /full root commit SHA/], ["0".repeat(40), /names no commit/]]) {
    await assert.rejects(run("missing", { worktree, shared: { root, head: invalid } }), error);
    assert.deepEqual(calls, []);
  }
});

test("a check missing from that root fails the same way under each temporary root, which is no progress", async () => {
  ({ shared } = JSON.parse(select(head).stdout));
  await assert.rejects(run("missing-check", { worktree, shared, ciCycles: 4, ci: 'sh "$EPIC_ROOT/checks/jobs"' }),
    /no progress.*2\/4/);
  assert.deepEqual(calls, ["coder-1", "coder-2", "summary"]);
});

test("the loop of that member runs its gate, fix, hook and requested check at the pinned root, and its continuation keeps the root", async () => {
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
});

test("the commit of that loop's fix advances the review base: a continuation cannot go back before it", async () => {
  // The fixer's commit advances the review base for a stand repair. Going back would
  // let a later coder replace the branch and discard the saved base.
  const repaired = git(worktree, "rev-parse", "HEAD");
  assert.notEqual(repaired, memberHead);
  const next = { worktree, continue: "member" };
  await assert.rejects(run("back", { ...next, base: memberHead + "^" }), /does not descend/);
  assert.deepEqual(calls, []);
  assert.ok(!records.has("review-loop/runs/back"));
  assert.equal((await run("forward", { ...next, base: repaired })).disposition, "passed");
  assert.equal(records.get("review-loop/runs/forward").base, repaired);
});
