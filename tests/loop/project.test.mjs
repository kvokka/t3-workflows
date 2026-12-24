// A loop on a real project: the gate it reads from the commit, the branch and the base it holds its coder to, and when
// repeated work counts as no progress.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, beforeEach, test } from "node:test";
import { GATE, sandbox } from "../support/repos.mjs";
import { commands, fakeAgent, git, records } from "../support/runtime.mjs";

const { dir: tmp, repo, cleanup } = sandbox("loop-project");
after(cleanup);
process.env.TMPDIR = join(tmp, "scratch");
mkdirSync(process.env.TMPDIR);
const write = (cwd, name, text) => writeFileSync(join(cwd, name), text);
const commit = (cwd) => {
  git(cwd, "add", ".");
  git(cwd, "commit", "--allow-empty", "-qm", "test: change the project");
  return git(cwd, "rev-parse", "HEAD");
};
const calls = [];
let project, code, review, made = 0;
beforeEach(() => {
  records.clear();
  project = repo(`worker-${++made}`, { files: { "t3.json": GATE } });
});
T3.agent = fakeAgent((name, { brief }) => {
  calls.push(name);
  if (name.startsWith("reviewer")) review = brief;
  const value = name.startsWith("coder") ? { status: "done", report: "ready", observations: [], ...code() }
    : name.startsWith("reviewer") ? { score: 9, findings: [], review: "done", observations: [] } : { summary: "summary" };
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

test("a gate that git ignores is no gate, and a command the input gives runs in its place", async () => {
  git(project, "rm", "-q", "--cached", "t3.json");
  write(project, ".gitignore", "t3.json\n");
  commit(project);
  await assert.rejects(run("ignored"), /No CI command.*t3.json.*pass "ci"/s);
  assert.deepEqual(calls, []);
  assert.equal((await run("override", { ci: 'echo once >> "$HOME/override"' })).disposition, "passed");
  assert.equal(readFileSync(join(tmp, "override"), "utf8"), "once\n");
});

test("a repeated failure costs one retry: changing times, log paths and prose do not grant more", async () => {
  const failing = 'echo attempt >> "$HOME/ci-history"; echo "error: no fonts after $$ms"; exit 8';
  await assert.rejects(run("red", { ci: failing, ciCycles: 15 }, () => ({ report: "attempt " + calls.length })),
    /no progress.*CI.*exit 8.*2\/15.*0\/3/);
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
    await assert.rejects(run("waiting"), /Expected main.*personal-work/);
    assert.deepEqual(calls, []);
  } finally {
    T3.within = within;
  }
});

test("a coder that replaces the base commit stops the run before the review, whatever its branch and checks say", async () => {
  await assert.rejects(run("amend", {}, () => {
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
  await assert.rejects(run("removed", {}, () => {
    git(project, "rm", "-q", "--cached", "t3.json");
    write(project, ".gitignore", "t3.json\n");
    commit(project);
  }), /No CI command.*t3.json/s);
  assert.deepEqual(calls, ["coder-1", "summary"]);
});

test("a continuation can move the review base forward to the work of the run before, and never behind the base it was given", async () => {
  const before = git(project, "rev-parse", "HEAD");
  const base = commit(project);
  let head;
  await run("first", {}, () => {
    head = commit(project);
    return {};
  });
  assert.equal(records.get("review-loop/runs/first").base, base);
  commands.runs.first = { run: { workflow: "review-loop", status: "completed" }, steps: [] };
  await assert.rejects(run("back", { continue: "first", base: before }), /does not descend/);
  assert.deepEqual(calls, []);
  assert.ok(!records.has("review-loop/runs/back"));
  assert.equal((await run("forward", { continue: "first", base: head })).disposition, "passed");
  assert.equal(records.get("review-loop/runs/forward").base, head);
});
