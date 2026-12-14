// The architect's decision to finish, on program branches of disposable repositories.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fakeAgent, git, assertReviewBrief } from "./test-runtime.mjs";

const { readPrompts } = await import("./shell.mjs");
const { ARCHITECT } = await import("./sessions.mjs");
let notice, drafts, briefs, reviews, reviewBriefs, override, submitted;
T3.agent = fakeAgent((name, { brief, model, thread }) => {
  if (!thread) assert.deepEqual(model, override ?? ARCHITECT);
  if (name.startsWith("completion-")) {
    assert.equal(thread, undefined);
    assertReviewBrief(brief);
    reviewBriefs.push(brief);
    return reviews.shift() ?? { outcome: "done", value: { gaps: [] } };
  }
  assert.equal(name, `milestone-${briefs.length + 1}`);
  briefs.push(brief);
  const draft = drafts.shift();
  return { outcome: "done", value: typeof draft === "function" ? draft() : draft };
});
const { checkGoal } = await import("./program-completion.mjs");
const { architect } = await import("./program-architect.mjs");
const tmp = mkdtempSync(join(tmpdir(), "program-completion-"));
const root = join(tmp, "o", "product");
const peer = join(tmp, "o", "service");
const branch = "program/p";
const write = (cwd, file, body) => {
  mkdirSync(dirname(join(cwd, file)), { recursive: true });
  writeFileSync(join(cwd, file), body);
};
const commit = (cwd) => {
  git(cwd, "add", "-A");
  git(cwd, "commit", "-qm", "work");
  return git(cwd, "rev-parse", "HEAD");
};
const roadmap = "plan/current.txt";
const setup = { bases: {}, worktree: root, places: { root, service: peer }, repos: { service: peer }, roadmap };
const plan = { done: false, title: "Build", task: "Export", note: "In progress" };
const address = { criterion: "Export", repo: "service", file: "tests/export.js", line: 3 };
const done = { done: true, title: "", task: "", note: "Export verified", coverage: [address] };
const prompts = await readPrompts(new URL("../program/", import.meta.url), ["milestone", "prd", "by-epic", "completion"]).run();
const run = (goal, ...answers) => {
  setup.planning = { root: git(root, "rev-parse", branch), service: git(peer, "rev-parse", branch) };
  drafts = answers;
  briefs = [];
  reviewBriefs = [];
  return architect({
    input: { root, goal, base: "main", architect: override, epic: { planReviewers: [] } }, run: { id: "test" }, n: 2, branch, setup,
    land: (goal) => Effect.sync(() => { submitted = goal; return { pulls: "" }; }),
    prompts, end: (reason, _, publicReason) => { notice = publicReason; return Effect.fail(new Error(reason)); },
  }).run();
};
try {
  process.env.HOME = process.env.TMPDIR = tmp;
  process.env.PATH = tmp + ":" + process.env.PATH;
  writeFileSync(join(tmp, "mise"), "#!/bin/sh\necho '{}'\n", { mode: 0o755 });
  for (const cwd of [root, peer]) {
    mkdirSync(cwd, { recursive: true });
    git(cwd, "init", "-qb", "main");
    git(cwd, "config", "core.hooksPath", "/dev/null");
    write(cwd, "README.md", "Product manual");
    write(cwd, "t3.json", JSON.stringify({ scripts: [
      { name: "ci", command: cwd === root ? 'echo checked >> "$HOME/checks"; ! grep -q broken README.md'
        : 'echo "$EPIC_ROOT_SHA" >> "$HOME/pairs"; test "$(git -C "$EPIC_ROOT" rev-parse HEAD)" = "$EPIC_ROOT_SHA" && test ! -f "$EPIC_ROOT/reject-service"' },
      { name: "ci-fix", command: "exit 9" },
    ] }));
    if (cwd === root) write(cwd, "epic.json", '{"repos":{"root":{"path":"."},"service":{"path":"../service","sharedChecks":["reject-service"]}}}');
    setup.bases[cwd === root ? "root" : "service"] = commit(cwd);
    git(cwd, "switch", "-qc", branch);
  }
  write(peer, address.file, "\n\ntest('export', verifyExport);\n");
  commit(peer);
  git(peer, "switch", "-q", "main");
  write(peer, "only-here.js", "\n\nabsent from the program");
  commit(peer);
  write(peer, "untracked.js", "\n\nonly on disk");

  reviews = [];
  const text = "Add export";
  const page = { criterion: "Guide", repo: "root", file: "README.md", line: 1 };
  // A damaged draft can reach this guard directly, never through a successful agent result.
  for (const invalid of [{ note: " \t" }, { coverage: undefined }, { coverage: [] }]) {
    await assert.rejects(checkGoal({ setup, branch }, { ...done, ...invalid }).run(), /nonempty final note|Give coverage/);
  }
  for (const change of [
    { criterion: " " }, { repo: "constructor" }, { file: "" }, { file: "only-here.js" }, { file: "untracked.js" },
    { line: 0 }, { line: 1 }, { line: 4 },
  ]) {
    const next = await run(text, { ...done, coverage: [page, { ...address, ...change }] }, plan);
    assert.equal(next.done, false);
    assert.match(briefs[1], /workflow refused/);
  }
  await assert.rejects(run(text, ...Array(3).fill({ ...done, coverage: [{ ...address, line: 0 }] })), /coverage/);
  assert.equal((await run(text, done, plan)).done, false);
  assert.match(briefs[1], /Expected a clean program/);
  git(peer, "switch", "-q", branch);
  rmSync(join(peer, "untracked.js"));
  for (const gap of ["Missing import criterion", "Unresolved owner obligation", "QA result was not checked"]) {
    reviews = [{ outcome: "done", value: { gaps: [gap] } }];
    const next = await run(text, done, plan);
    assert.equal(next.done, false);
    assert.match(briefs[1], new RegExp(gap));
    assert.equal(reviewBriefs.length, 1);
  }
  reviews = [{ outcome: "failed", reason: "unavailable" }];
  await assert.rejects(run(text, done), /Completion review failed: Session state unknown.*completion-1/);
  // A blank gap is the reviewer's to correct: the result is refused as a submission that does not fit.
  reviews = [{ outcome: "done", value: { gaps: ["Missing import criterion", " "] } }];
  await assert.rejects(run(text, done), /Completion review failed: Result missing or invalid.*completion-1/);
  reviews = [];
  override = { instanceId: "local", model: "planner" };
  const checked = await run(text, { ...done, coverage: [page, address] });
  override = undefined;
  assert.match(reviewBriefs[0], /Add export.*Previous report.*Export verified.*Claimed coverage.*service\/tests\/export.js:3/s);
  assert.deepEqual(submitted.heads, { root: git(root, "rev-parse", branch), service: git(peer, "rev-parse", branch) });
  for (const head of Object.values(submitted.heads)) assert.ok(reviewBriefs[0].includes(head));
  assert.match(checked.note, /Guide.*root\/README.md:1.*Export.*service\/tests\/export.js:3/s);

  const checks = () => readFileSync(join(tmp, "checks"), "utf8").trim().split("\n").length;
  assert.equal(checks(), 1);
  write(root, "README.md", "[broken](roadmap.md#gone)");
  commit(root);
  assert.equal((await run(text, done, plan)).done, false);
  assert.match(briefs[1], /Root CI.*failed/);
  assert.equal(reviewBriefs.length, 0);
  assert.equal(checks(), 2);
  write(root, "README.md", "Product manual");
  commit(root);
  assert.ok((await run(text, done)).done);
  assert.equal(checks(), 3);

  // A root loop can supply proof for the final commit. A different command invalidates it.
  const { ciOf, checkedGate } = await import("./review-loop-ci.mjs");
  write(root, "t3.json", '{"scripts":[{"name":"ci","command":"echo checked >> $HOME/checks"}]}');
  commit(root);
  const ci = await ciOf(1, { project: true, setup: { worktree: root, branch }, logs: join(tmp, "ci"), budgets: { ci: 30 } }).run();
  assert.equal(ci.code, 0);
  assert.ok((await run(text, done)).done);
  assert.equal(checks(), 4);
  await checkedGate(root, branch).set({ head: ci.head, ci: "different", log: ci.log }).run();
  assert.ok((await run(text, done)).done);
  assert.equal(checks(), 5);

  // The service was built in an earlier milestone. A new shared gate invalidates its proof.
  const pairs = () => readFileSync(join(tmp, "pairs"), "utf8").trim().split("\n");
  assert.equal(pairs().length, 3);
  write(root, "reject-service", "changed check");
  const rejected = commit(root);
  assert.equal((await run(text, done, plan)).done, false);
  assert.match(briefs[1], /service CI.*failed/);
  assert.equal(reviewBriefs.length, 0);
  assert.equal(pairs().at(-1), rejected);
  await assert.rejects(run(text, done, done, done), /service CI.*failed/);
  assert.match(notice, /Final CI failed.*goal-ci-3\/service.*run=test/);
  assert.ok(!notice.includes(tmp));
  // Even an unchanged service consumes this root input. Roadmap edits alone need no such run.
  const original = setup.bases.service;
  setup.bases.service = git(peer, "rev-parse", branch);
  assert.equal((await run(text, done, plan)).done, false);
  assert.match(briefs[1], /service CI.*failed/);
  const count = pairs().length;
  git(root, "rm", "-q", "reject-service");
  write(root, roadmap, "No open work");
  commit(root);
  assert.ok((await run(text, done)).done);
  assert.equal(pairs().length, count);
  setup.bases.service = original;

  await assert.rejects(run("PRD.md", done, done, done), /No retirement/);
  // A different goal file can finish with the root's unrelated PRD and its links still in place.
  write(root, "PRD.md", "# New product\nExport\n");
  write(root, roadmap, "[Goal](../PRD.md#export)");
  write(root, "brief.md", text);
  const source = commit(root);
  assert.ok((await run("brief.md", done)).done);
  assert.doesNotMatch(briefs[0], /PRD\.md|prdSource|retirement/);
  const goal = "./PRD.md";
  assert.equal((await run(goal, done, plan)).done, false);
  assert.match(briefs[0], /Retiring the root `PRD.md`.*`prdSource`/s);
  assert.match(briefs[1], /PRD.md/);
  assert.equal((await run(goal, plan)).done, false);
  assert.match(readFileSync(join(root, "PRD.md"), "utf8"), /Export/);

  // Interruption after the retirement commit. Resume from Git, including a correction to a stale pointer.
  git(root, "rm", "-q", "PRD.md");
  commit(root);
  const finish = { ...done, prdSource: source };
  await assert.rejects(run(goal, plan, plan, plan), /PRD.md/);
  write(root, "engineering/rules-docs.md", "Keep the root `PRD.md` until completion.");
  write(root, "README.md", "[Other brief](docs/PRD.md)");
  commit(root);
  git(root, "branch", "-f", "main", "HEAD");
  reviews = Array(2).fill({ outcome: "done", value: { gaps: [], scope: "Goal added after the start. Nothing was withdrawn." } });
  const closed = await run(goal, finish, () => { write(root, roadmap, "No open work"); commit(root); return finish; });
  assert.match(briefs[1], /plan\/current.txt/);
  assert.ok(closed.note.includes(source));
  assert.ok(reviewBriefs[0].includes(`${source}:PRD.md`));
  assert.ok((await run(goal, finish)).done);
  write(root, "AGENTS.md", "Read `PRD.md`.");
  write(root, "engineering/overview.md", "[goal]: ../PRD.md");
  commit(root);
  await assert.rejects(run(goal, finish, finish, finish), /AGENTS.md.*engineering\/overview.md/);
  await assert.rejects(run(goal, done, done, done), /prdSource/);
  const wrong = { ...finish, prdSource: git(root, "rev-parse", "HEAD") };
  await assert.rejects(run(goal, wrong, wrong, wrong), /prdSource/);

  // The architect finds a gap on resume and puts the goal back before handing work to the next build.
  const reopened = await run(goal, plan, () => {
    git(root, "restore", "--source", source, "--", "PRD.md", roadmap);
    commit(root);
    return plan;
  });
  assert.equal(briefs.length, 2);
  assert.equal(reopened.task, plan.task);

  // The parent of retirement alone can hide a missing criterion. A moved main must not change the comparison.
  write(root, "AGENTS.md", "See the roadmap.");
  write(root, "engineering/overview.md", "Overview");
  write(root, "PRD.md", "Export\nImport\n");
  const start = setup.bases.root = commit(root);
  write(root, "PRD.md", "Export\n");
  const reduced = { ...done, prdSource: commit(root) };
  git(root, "rm", "-q", "PRD.md");
  write(root, roadmap, "No open work");
  commit(root);
  git(root, "branch", "-f", "main", "HEAD");
  submitted = undefined;
  await assert.rejects(run(goal, reduced), /Completion review failed: Result missing or invalid/);
  assert.equal(submitted, undefined);
  for (const brief of [briefs[0], reviewBriefs[0]]) assert.ok(brief.includes(`${start}:PRD.md`));
  assert.ok(reviewBriefs[0].includes(`${reduced.prdSource}:PRD.md`));
  assert.match(reviewBriefs[0], /owner.*-Import/s);
  reviews = [{ outcome: "done", value: { gaps: ["No owner decision removes Import"] } }];
  assert.equal((await run(goal, reduced, () => {
    git(root, "restore", "--source", reduced.prdSource, "--", "PRD.md", roadmap);
    commit(root);
    return plan;
  })).task, plan.task);
  assert.match(briefs[1], /Restore the goal.*No owner decision removes Import/s);
  write(root, "engineering/decisions.md", "Owner decision 7. Drop Import.");
  const authorized = { ...done, prdSource: commit(root) };
  git(root, "rm", "-q", "PRD.md");
  write(root, roadmap, "No open work");
  commit(root);
  reviews = [{ outcome: "done", value: { gaps: [], scope: "Import removed by owner decision 7 in engineering/decisions.md." } }];
  const finished = await run(goal, authorized);
  assert.ok(finished.done);
  assert.equal(submitted.prdDiff, undefined);
  assert.doesNotMatch(finished.note, /-Import|decision 7/);

  // Goal review reopens a retirement. An internal pointer need not come back with the goal.
  write(root, "PRD.md", "Export\nImport\n");
  write(root, "AGENTS.md", "Read PRD.md");
  write(root, roadmap, "Goal: PRD.md");
  setup.bases.root = commit(root);
  let parent;
  reviews = [{ outcome: "done", value: { gaps: ["Missing Export tests"] } }];
  const more = await run(goal, () => {
    write(root, "PRD.md", "Export\n");
    parent = commit(root);
    git(root, "rm", "-q", "PRD.md");
    write(root, roadmap, "Complete");
    write(root, "AGENTS.md", "Read the roadmap");
    commit(root);
    return { ...done, prdSource: parent };
  }, () => {
    git(root, "restore", "--source", parent, "--", "PRD.md", roadmap);
    commit(root);
    return plan;
  });
  assert.match(briefs[1], /Missing Export tests/);
  assert.equal(more.task, plan.task);
  // A file planning may not change goes back to the architect. Restored, the plan stands.
  let changed;
  const restored = await run(goal, () => {
    changed = git(root, "rev-parse", "HEAD");
    write(root, "PRD.md", "Other work");
    commit(root);
    return plan;
  }, () => {
    git(root, "revert", "--no-edit", "HEAD");
    return plan;
  });
  assert.match(briefs[1], new RegExp(`workflow refused.*Planning changed PRD.md.*restore the file to ${changed}`));
  assert.equal(restored.task, plan.task);
  assert.equal(restored.heads.root, git(root, "rev-parse", branch));
  // Left as it is, it ends the program with the architect's last turn.
  await assert.rejects(run(goal, () => {
    write(root, "PRD.md", "Other work");
    commit(root);
    return plan;
  }, plan, plan), /Planning changed PRD.md/);
  assert.equal(briefs.length, 3);
  assert.match(notice, /Planning changed files it may not.*plan-files-3/);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
