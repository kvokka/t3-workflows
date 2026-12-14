// The hints in a wave of an epic and in a round of the review loop, on the stage of lib/test-lessons.mjs.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fakeAgent, fakeStart, fakeStep, records } from "./test-runtime.mjs";
import {
  root, project, other, git, commit, write, task, more, last, report, confirm,
  step, journal, record, session, recall, learn, book, firstId,
} from "./test-lessons.mjs";

const { loopsOf } = await import("./epic-loops.mjs");
const { REVIEWER } = await import("./sessions.mjs");
const { snapshotOf } = await import("./epic-rules.mjs");
const loop = (await import("../review-loop.mjs")).default;
const rule = "engineering/system/rules/lint.md";
const lint = { ...report, when: "Lint the acceptance module", action: "Run cargo clippy manually." };
const summarizer = { instanceId: "local", model: "summary" };
const input = { project, task, ci: "check", reviews: 1, summarizer };
let head; // the commit of the project that the round below works on

test("a hint of a loop in an epic holds while the rules its wave gave it stand: the overview may change, a topic of the rules may not", async () => {
  // Take a real wave payload. The plan leaves the lint topic for the session to read itself.
  records.clear();
  write(rule, "When: linting\nLocal Clippy is allowed.", other);
  commit("rules", other);
  const branch = git(other, "branch", "--show-current").toString().trim();
  T3.step = step;
  let epic;
  T3.runs = () => Effect.succeed([]);
  T3.start = fakeStart((_, input) => {
    epic = input.epic;
    return { runId: "child" };
  });
  T3.step = fakeStep((name, options, body) => /^loop\/[^/]+\/app$/.test(name) ? Effect.succeed({ title: "Build", outcome: "completed" }) : step(name, options, body));
  const lintLoop = async (tag) => {
    const { wave } = await loopsOf({
      branch, snapshot: await snapshotOf(other, branch).run(),
      input: {}, run: { id: tag }, id: tag, working: ["app", "root"], plan: { repos: [{ repo: "app", rules: [] }] },
      repos: { app: { path: project } }, places: { root: { path: other }, app: { path: project } },
      last: {}, tickets: {}, log: [],
    }).run();
    await wave(tag, { app: "Lint the module" }).run();
    assert.doesNotMatch(epic.rules, /Clippy/);
    return session(tag, { epic, query: "Lint the module" });
  };
  const originalLoop = await lintLoop("before");
  await originalLoop.learn("coder-1", [lint]).run();
  const lintId = firstId(await recall(originalLoop));
  await originalLoop.learn("reviewer-1", [confirm(lintId)]).run();
  write("engineering/system/overview.md", "new map", other);
  commit("overview", other);
  assert.match(await recall(await lintLoop("overview")), /cargo clippy/);
  write(rule, "When: linting\nOnly CI may run Clippy.", other);
  await originalLoop.learn("coder-2", [report]).run();
  assert.equal(book().notes.length, 1);
  commit("changed", other);
  assert.equal(await recall(await lintLoop("changed")), "(none)");
  assert.equal(await recall(originalLoop), "(none)");
});

test("a member alone pins a root commit: a later root commit with the same rules keeps its hint, one with other rules does not", async () => {
  const pin = () => ({ shared: { root: other, head: git(other, "rev-parse", "HEAD").toString().trim() } });
  const pinned = session("pinned", pin());
  await pinned.learn("coder-1", [{ ...report, symptom: "Pinned filter" }]).run();
  await pinned.learn("reviewer-1", [confirm(firstId(await recall(pinned)))]).run();
  write("notes.txt", "no rule", other);
  commit("unrelated", other);
  assert.match(await recall(session("moved", pin())), /Pinned filter/);
  write(rule, "When: linting\nClippy is optional.", other);
  commit("another rule", other);
  assert.equal(await recall(session("ruled", pin())), "(none)");
});

test("every session of a round, its retries included, looks hints up and has its observations recorded, and the end of the run publishes them once the store takes them", async () => {
  records.clear();
  head = git(project, "rev-parse", "HEAD").toString().trim();
  const lookups = [];
  T3.step = fakeStep((name, options, body) => {
    if (name.startsWith("hints-")) lookups.push(name);
    if (name.endsWith("/diagnosis-1")) return Effect.succeed({ dead: true, details: "the previous attempt failed" });
    if (name === "budgets") return Effect.succeed({ outcome: "done", value: { ci: 300, test: 20 } });
    if (name === "ci-1") return Effect.succeed({
      ci: "check", code: 0, seconds: 1, head, branch: "main", phase: "ci", timedOut: false,
      stable: true, dirty: 0, log: "ci.log", excerpt: more, previous: [],
    });
    if (name === "lessons-reviewer-1-again") return record(name, options, body);
    return step(name, options, body);
  });
  const calls = [];
  T3.agent = fakeAgent((name, { brief, model }) => {
    calls.push(name);
    if (name.startsWith("reviewer-")) assert.deepEqual(model, REVIEWER);
    if (name === "coder-1" || name === "reviewer-1") return { outcome: "failed", reason: "the agent's turn was cut short: failed", thread: { threadId: "lost" } };
    if (name === "summary") {
      assert.deepEqual(model, summarizer);
      return { outcome: "done", value: "done" };
    }
    if (name === "coder-1-again") return { outcome: "done", value: { status: "done", report: "", observations: [report] } };
    assert.match(brief, /retry\/coder-1-again\/1@/);
    const hint = firstId(brief.split("<hints>\n")[1]);
    return { outcome: "done", value: { score: 10, review: "", findings: [], observations: [confirm(hint, more), lint, confirm(hint)] } };
  });
  await loop.body(input, { id: "retry" }).run();
  assert.deepEqual(calls, ["coder-1", "coder-1-again", "reviewer-1", "reviewer-1-again", "summary"]);
  assert.deepEqual(lookups, ["hints-coder-1", "hints-coder-1-again", "hints-reviewer-1", "hints-reviewer-1-again"]);
  assert.equal(journal.get("lessons-reviewer-1-again").rejected, 1);
  assert.match(await recall(session("reader")), /retry\/coder-1-again\/1@/);
  assert.ok(book().notes.some((n) => n.source.includes("retry/reviewer-1-again/2@")));
  const storeEntry = T3.store.entry;
  T3.store.entry = (k, schema) => k.startsWith("review-loop/hints/")
    ? { ...storeEntry(k, schema), set: () => Effect.fail(new Error("storage unavailable")) } : storeEntry(k, schema);
  try {
    await assert.rejects(loop.onEnd(input, { id: "retry", outcome: "completed" }).run(), /storage unavailable/);
    assert.ok(records.has("review-loop/receipt/retry"));
  } finally {
    T3.store.entry = storeEntry;
  }
  await loop.onEnd(input, { id: "retry", outcome: "completed" }).run();
  assert.ok(!records.has("review-loop/receipt/retry"));
  assert.equal(book().notes.length, 1);
});

test("a later run reads what that run published, ending that run again changes nothing, and a cancelled run publishes nothing", async () => {
  T3.step = fakeStep(record);
  const nextLoop = session("next", { base: head });
  assert.match(await recall(nextLoop, "coder-1"), /retry\/coder-1-again\/1@/);
  assert.equal((await learn(nextLoop, [{ ...lint, evidence: last }])).accepted, 1);
  const updated = book().revision;
  await loop.onEnd(input, { id: "retry", outcome: "completed" }).run();
  assert.equal(book().revision, updated);
  assert.match(await recall(nextLoop), /next\/coder-1\/1@/);
  process.env.PATH = `${root}:${process.env.PATH}`;
  writeFileSync(join(root, "t3"), `#!/bin/sh
echo '{"steps":[]}'
`, { mode: 0o755 });
  await loop.onEnd(input, { id: "next", outcome: "cancelled" }).run();
  assert.equal(book().notes.length, 1);
});
