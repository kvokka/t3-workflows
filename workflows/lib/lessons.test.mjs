// Real worktree contents with a synthetic clock, a local judge and an in-memory T3 store.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { mock } from "node:test";
import { records } from "./test-runtime.mjs";

const { loopsOf } = await import("./epic-loops.mjs");
const { lessons } = await import("./lessons.mjs");
const { readPrompts } = await import("./shell.mjs");
const prompts = await readPrompts(new URL("../review-loop/", import.meta.url), ["judge"]).run();
const root = mkdtempSync(join(tmpdir(), "lessons-"));
const project = join(root, "o", "app");
const other = join(root, "o", "other");
const git = (cwd, ...args) => execFileSync("git", args, { cwd, stdio: "pipe" });
const commit = (message, cwd = project) => {
  git(cwd, "add", ".");
  git(cwd, "-c", "user.name=Test", "-c", "user.email=test@example.org", "-c", "core.hooksPath=/dev/null", "commit", "-qm", message);
};
const write = (name, text, cwd = project) => {
  mkdirSync(dirname(join(cwd, name)), { recursive: true });
  writeFileSync(join(cwd, name), text);
};
const task = "Verify integration filters with the acceptance suite";
const report = {
  when: "Filtering integration tests", symptom: "The unit runner selects zero cases",
  action: "Use the acceptance task for integration filters.", files: ["tasks.sh"], evidence: "Filter A selected one case in acceptance",
};
const keep = (matches = 0, terms = ["acceptance"], temporary = false) => ({ matches, terms, temporary, report: 1 });
const accept = (...items) => ({ outcome: "done", value: { keep: items, withdraw: [] } });
let verdict;
let judges = 0;
let hour = 0;
const ms = 3600000;
mock.method(Date, "now", () => hour * ms);
T3.store.transaction = (body) => body;
T3.agent = { try: (name, { brief }) => Effect.promise(async () => {
  judges++;
  assert.match(brief, /<reports>\n\{"id":1/);
  return typeof verdict === "function" ? verdict(name) : verdict;
}) };
const steps = [];
const step = T3.step;
T3.step = (name, options, body) => Effect.tap(step(name, options, body), (result) => Effect.sync(() => steps.push([name, result])));
const session = (id, { cwd = project, branch = "main", base = "start", epic, worktree = cwd, query = task } = {}) =>
  lessons({ input: { project: cwd, epic }, run: { id }, setup: { worktree, branch, base }, prompts, task: query, answers: [], ci: "check" });
const recall = (who = session("reader")) => who.recall("reviewer-1").run();
const learn = async (id, item = report, choice = accept(keep()), name = "coder-1") => {
  verdict = choice;
  await session(id).learn(name, [item]).run();
};
const notes = () => [...records.values()][0].notes;

try {
  for (const cwd of [project, other]) {
    write("tasks.sh", "acceptance() { run tests/it; }", cwd);
    write("AGENTS.md", "Use lint --fix", cwd);
    git(cwd, "init", "-qb", "main");
    commit("base", cwd);
  }
  symlinkSync(join(other, "tasks.sh"), join(project, "outside"));
  commit("link");
  await session("empty").learn("coder-1", []).run();
  for (const file of ["outside", "../other/tasks.sh", "missing", join(other, "tasks.sh")])
    await learn("invalid", { ...report, files: [file] });
  assert.equal(judges, 0);
  await learn("failure", report, { outcome: "failed", reason: "timeout" });
  await learn("rejected", report, accept());
  assert.equal(await recall(), "(none)");
  assert.equal(records.size, 0);

  // The very next reviewer can use it. Neither a second role in the same run nor a replay confirms it.
  await learn("first", report, accept(keep(), keep()));
  assert.match(await recall(session("first")), /Use the acceptance task.*first\/coder-1\/1@/);
  assert.equal(await recall(session("unrelated", { query: "Cut a release" })), "(none)");
  assert.match(await recall(session("path", { query: "Edit tasks.sh" })), /acceptance/);
  assert.equal(await recall(session("other", { cwd: other })), "(none)");
  assert.equal(await recall(session("mismatch", { worktree: other })), "(none)");
  git(project, "switch", "-qc", "topic");
  assert.equal(await recall(), "(none)");
  git(project, "switch", "-q", "main");
  hour = 1;
  await learn("first", { ...report, evidence: "Also B" }, accept(keep(1)), "reviewer-1");
  await learn("copy", report, accept(keep(1)));
  await learn("copy", report);
  assert.deepEqual(notes().map((n) => n.expires), [48 * ms]);

  for (let i = 1; i <= 20; i++) {
    hour = i * 2;
    await recall(session(`idle-${i}`, { query: "Update the changelog" }));
  }
  hour = 45;
  assert.match(await recall(), /Use the acceptance task/);
  await learn("second", { ...report, evidence: "Filter C selected three cases" }, accept(keep(1)));
  assert.equal(notes()[0].expires, (45 + 7 * 24) * ms);
  hour += 48;
  await learn("third", { ...report, evidence: "Filter D selected two cases" }, accept(keep(1)));
  assert.equal(notes()[0].expires, (hour + 30 * 24) * ms);
  hour += 30 * 24 - 1;
  assert.match(await recall(), /third/);
  hour++;
  await recall(session("elsewhere", { cwd: other }));
  assert.equal(records.size, 0);

  await learn("transient", report, accept(keep(0, ["acceptance"], true)));
  hour += 6;
  assert.equal(await recall(), "(none)");
  await learn("once");
  hour += 48;
  assert.equal(await recall(), "(none)");

  const lint = { ...report, when: "Linting", symptom: "Formatting fails", action: "Run lint with --fix." };
  const linting = () => recall(session("lint", { query: "Lint the module" }));
  await learn("before", lint, accept(keep(0, ["lint"])));
  assert.match(await linting(), /--fix/);
  write("AGENTS.md", "Use lint --check only");
  assert.equal(await linting(), "(none)");
  commit("require check only");
  await learn("after", { ...lint, action: "Run lint with --check." }, accept(keep(0, ["lint"])));
  assert.match(await linting(), /--check/);
  assert.doesNotMatch(await linting(), /--fix/);
  write("engineering/system/overview.md", "a revised introduction");
  assert.match(await linting(), /--check/);
  for (const file of ["engineering/system/rules.md",
    "engineering/system/rules/lint.md", "engineering/decisions.md", "src/CLAUDE.md", "tasks.sh"]) {
    commit(file);
    await learn(file);
    assert.match(await recall(), /acceptance/);
    write(file, "new policy");
    assert.equal(await recall(), "(none)", file);
  }
  commit("update script");
  // A judge that changes nothing must leave a concurrent withdrawal valid.
  await learn("original");
  await learn("withdraw", report, async () => {
    await learn("empty", report, accept());
    await learn("duplicate", report, accept(keep(1)));
    return { outcome: "done", value: { keep: [], withdraw: [1] } };
  });
  assert.equal(await recall(), "(none)");

  // Two judges read the same revision. The late confirmation must never resurrect a revoked hint.
  await learn("saved");
  await learn("slow", { ...report, evidence: "D" }, async () => {
    await learn("withdraw", report, { outcome: "done", value: { keep: [], withdraw: [1] } });
    return accept(keep(1));
  });
  assert.equal(await recall(), "(none)");
  assert.ok(steps.some(([, row]) => row.value === "Discarded a superseded verdict"));
  await learn("racing edit", report, () => {
    write("tasks.sh", "different command");
    return accept(keep());
  });
  assert.equal(await recall(), "(none)");
  assert.ok(steps.some(([, row]) => row.value?.includes("evidence changed")));
  assert.deepEqual(steps.filter(([, row]) => row.failed).map(([, row]) => row.failed),
    ["The worktree belongs to another project", "The branch changed"]);

  records.clear();
  commit("common rules and tasks");
  const first = "milestone/p-m1";
  const next = "milestone/p-m2";
  const base = git(project, "rev-parse", "HEAD").toString().trim();
  git(project, "switch", "-qc", first);
  verdict = accept(keep());
  const local = session("local", { branch: first, base });
  await local.learn("coder-1", [report]).run();
  assert.match(await recall(local), /local\/coder-1/);
  git(project, "switch", "-qc", "sibling");
  assert.equal(await recall(session("parallel", { branch: "sibling", base })), "(none)");
  git(project, "switch", "-q", first);
  verdict = { outcome: "done", value: { keep: [], withdraw: [1] } };
  await local.learn("reviewer-1", [report]).run();
  assert.equal(await recall(local), "(none)");
  write("feature", "first change");
  commit("feature");
  verdict = accept(keep());
  await session("feature", { branch: first, base }).learn("reviewer-1", [report]).run();
  git(project, "switch", "-q", "main");
  assert.equal(await recall(), "(none)");
  git(project, "merge", "--ff-only", first);
  git(project, "switch", "-qc", next);
  assert.match(await recall(session("following", { branch: next })), /feature\/reviewer-1/);
  write("feature", "second change");
  commit("second feature");
  verdict = { outcome: "done", value: { keep: [], withdraw: [1] } };
  await session("revoke", { branch: next }).learn("reviewer-1", [report]).run();
  assert.equal(await recall(session("later", { branch: next })), "(none)");
  git(project, "switch", "-q", "main");
  assert.match(await recall(), /feature\/reviewer-1/);
  git(project, "merge", "--ff-only", next);
  assert.equal(await recall(), "(none)");

  // A fresh clone of main after a squash lacks both the source and the withdrawal on the topic branch.
  records.clear();
  await learn("shared");
  await learn("obsolete", { ...report, symptom: "Old filter" });
  git(project, "switch", "-qc", "topic-work");
  write("feature", "topic change");
  commit("topic change");
  verdict = { outcome: "done", value: { keep: [keep()], withdraw: [1] } };
  await session("topic", { branch: "topic-work" }).learn("coder-1", [{ ...report, symptom: "New filter" }]).run();
  git(project, "switch", "-q", "main");
  git(project, "merge", "--squash", "topic-work");
  commit("squash");
  const squashed = await recall();
  assert.match(squashed, /obsolete\/coder-1/);
  assert.doesNotMatch(squashed, /topic\//);
  const source = join(root, "o", "source");
  renameSync(project, source);
  git(root, "clone", "--no-local", "--single-branch", source, project);
  const remaining = await recall();
  assert.match(remaining, /shared\/coder-1/);
  assert.doesNotMatch(remaining, /obsolete|topic\//);
  await learn("fresh", { ...report, symptom: "Another filter" });
  assert.match(await recall(), /fresh\/coder-1/);

  records.clear();
  for (let i = 0; i < 5; i++) await learn(`budget-${i}`, { ...report, symptom: `case ${i}` });
  const shown = await recall();
  assert.equal(shown.split("\n").length, 3);
  assert.ok(shown.length <= 1400);

  // Take the real child payload of a wave. The plan leaves the lint topic for the session to read itself.
  records.clear();
  const topic = "engineering/system/rules/lint.md";
  write(topic, "When: linting\nLocal Clippy is allowed.", other);
  const { wave } = await loopsOf({
    input: {}, run: { id: "parent" }, id: "epic", plan: { repos: [{ repo: "app", rules: [] }] },
    repos: { app: { path: project } }, places: { root: { path: other }, app: { path: project } },
    last: {}, tickets: {}, log: [],
  }).run();
  let epic;
  T3.start = (_, input) => Effect.sync(() => {
    epic = input.epic;
    return { runId: "child" };
  });
  T3.step = (name, options, body) => /^loop-.*-app$/.test(name) ? Effect.succeed({ outcome: "completed" }) : step(name, options, body);
  const lintLoop = async (tag) => {
    await wave(tag, { app: "Lint the module" }).run();
    assert.doesNotMatch(epic.rules, /Clippy/);
    return session(tag, { epic, query: "Lint the module" });
  };
  const originalLoop = await lintLoop("before");
  verdict = accept(keep(0, ["lint"]));
  await originalLoop.learn("coder-1", [{ ...lint, action: "Run cargo clippy manually." }]).run();
  write("engineering/system/overview.md", "new map", other);
  assert.match(await recall(await lintLoop("overview")), /cargo clippy/);
  verdict = () => {
    write(topic, "When: linting\nOnly CI may run Clippy.", other);
    return accept(keep());
  };
  await originalLoop.learn("reviewer-1", [report]).run();
  assert.deepEqual(notes().map((n) => n.action), ["Run cargo clippy manually."]);
  assert.equal(await recall(await lintLoop("changed")), "(none)");
  assert.equal(await recall(originalLoop), "(none)");

  // Replaying a completed judge and its evidence after a lost acknowledgement cannot publish a second time.
  records.clear();
  const journal = new Map();
  T3.step = (name, options, body) => {
    if (journal.has(name)) return Effect.succeed(journal.get(name));
    return Effect.tap(step(name, options, body), (result) => Effect.sync(() => journal.set(name, result)));
  };
  await learn("replayed");
  const original = structuredClone(notes());
  hour++;
  journal.delete("lessons-coder-1");
  await learn("replayed");
  assert.deepEqual(notes(), original);
  assert.equal(journal.get("lessons-coder-1").value, "Discarded a superseded verdict");

  // The source must point to the session that supplied the evidence, including on a retry.
  records.clear();
  const head = git(project, "rev-parse", "HEAD").toString().trim();
  T3.step = (name, options, body) => {
    if (name === "budgets") return Effect.succeed({ value: { ci: 300, test: 20 } });
    if (name === "ci-1") return Effect.succeed({ code: 0, seconds: 1, head, dirty: 0, log: "ci.log", excerpt: "", previous: [] });
    return step(name, options, body);
  };
  T3.agent.try = (name) => Effect.sync(() => {
    if (name === "coder-1" || name === "reviewer-1") return { outcome: "failed", reason: "timeout" };
    if (name.startsWith("judge-")) return accept(keep());
    if (name === "summary") return { outcome: "done", value: "done" };
    assert.ok(["coder-1-again", "reviewer-1-again"].includes(name));
    const value = name === "coder-1-again"
      ? { status: "done", report: "", observations: [report] }
      : { score: 10, review: "", findings: [], observations: [lint] };
    return { outcome: "done", value };
  });
  const loop = (await import("../review-loop.mjs")).default;
  await loop.body({ project, task, ci: "check", rounds: 1 }, { id: "retry" }).run();
  const hints = await recall();
  assert.match(hints, /retry\/coder-1-again\/1@/);
  assert.match(hints, /retry\/reviewer-1-again\/1@/);
} finally {
  mock.restoreAll();
  rmSync(root, { recursive: true, force: true });
}
