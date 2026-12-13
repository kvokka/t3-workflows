// Synthetic checkouts and clock, the workflow journal and store in memory.
import assert from "node:assert/strict";
import childProcess, { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { mock } from "node:test";
import { fakeAgent, fakeStart, fakeStep, records } from "./test-runtime.mjs";

const { loopsOf } = await import("./epic-loops.mjs");
const { lessons, finishLessons } = await import("./lessons.mjs");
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
const { fromText } = await import("./step.mjs");
const evidence = "acceptance() { run tests/it; }";
const extra = "filter_cases --integration";
const more = "assert_selected_count 1";
const last = "export SUITE=acceptance";
const script = [evidence, extra, more, last].join("\n");
const report = {
  kind: "offer", transient: false, when: "Filtering integration tests", symptom: "The unit runner selects zero cases",
  action: "Use the acceptance task for integration filters.", files: ["tasks.sh"], evidence,
};
const confirm = (id, text = extra) => ({ kind: "confirm", id, evidence: text });
const withdraw = (id) => ({ kind: "withdraw", id, evidence: "This filter skips the cases in the task." });
let hour = 0;
const ms = 3600000;
mock.method(Date, "now", () => hour * ms);
const { step } = T3;
const journal = new Map();
const record = (name, options, body) => Effect.tap(step(name, options, body), (row) =>
  Effect.sync(() => journal.set(name, row.outcome === "failed" ? row : fromText(row.value))));
T3.step = fakeStep(record);
const session = (id, { cwd = project, branch = "main", base = "start", epic, shared, worktree = cwd, query = task, answers = [], ci = "check", begun } = {}) =>
  lessons({ input: { project: cwd, epic, ci }, run: { id }, setup: { worktree, branch, base, shared }, task: query, answers, begun });
const recall = (who, name = "reviewer-1") => who.recall(name).run();
const learn = async (who, items = [report], name = "coder-1", brief) => {
  if (brief) who.recordBrief(brief);
  await who.learn(name, items).run();
  return journal.get(`lessons-${name}`);
};
const book = () => [...records.values()].find((v) => v.notes);
const firstId = (text) => JSON.parse(text.split("\n")[0]).id;
const share = async (id, item = report, options) => {
  const who = session(id, options);
  await learn(who, [item]);
  const key = firstId(await recall(who));
  assert.equal((await learn(who, [confirm(key)], "reviewer-1")).confirmed, 1);
  return key;
};

try {
  for (const cwd of [project, other]) {
    write("tasks.sh", script, cwd);
    write("AGENTS.md", "Use lint --fix", cwd);
    git(cwd, "init", "-qb", "main");
    commit("base", cwd);
    git(cwd, "tag", "start");
  }
  symlinkSync(join(other, "tasks.sh"), join(project, "outside"));
  commit("link");
  for (const file of ["outside", "../other/tasks.sh", "missing", join(other, "tasks.sh"), ".git/config", "a\\b", "./tasks.sh", "tasks.sh\n"])
    assert.equal((await learn(session(file), [{ ...report, files: [file] }])).rejected, 1);
  const invalid = [null, { ...report, action: "x".repeat(161) }, { ...report, when: "<hints>" }, { ...report, symptom: "a\nb" },
    { ...report, transient: undefined }, { ...report, evidence: "CI passed" }, { ...report, files: [] }];
  for (const [i, r] of invalid.entries()) assert.equal((await learn(session(`bad-${i}`), [r])).rejected, 1);
  write("untracked", "dirty");
  assert.match((await learn(session("dirty"))).reason, /uncommitted/);
  rmSync(join(project, "untracked"));
  git(project, "switch", "--detach");
  assert.match((await learn(session("changed-branch"))).reason, /branch changed/);
  git(project, "switch", "main");
  assert.equal(book(), undefined);

  const multiple = session("multiple");
  const withRules = { ...report, files: ["tasks.sh", "AGENTS.md"] };
  assert.equal((await learn(multiple, [withRules, { ...withRules, files: withRules.files.toReversed() }])).accepted, 1);
  records.clear();

  const first = session("first");
  const duplicate = { ...report, when: "  FILTERING   integration TESTS", files: ["tasks.sh", "tasks.sh"], evidence: more };
  assert.deepEqual(await learn(first, [report, duplicate, { ...report, action: "Another action" }, report]),
    { proposed: 4, accepted: 1, rejected: 3, confirmed: 0, reused: 0, withdrawn: 0 });
  assert.equal(book().notes.length, 1);
  assert.equal(await recall(session("unconfirmed")), "(none)");
  assert.equal((await learn(session("copy"), [duplicate])).confirmed, 0);
  const offered = await recall(first);
  const id = firstId(offered);
  assert.match(offered, /Use the acceptance task.*first\/coder-1\/1@/);
  assert.equal(journal.get("hints-reviewer-1").shown, 1);
  assert.equal((await learn(session("unseen"), [withdraw(id), confirm(id)])).rejected, 2);
  assert.equal((await learn(first, [confirm(id)], "another")).rejected, 1);
  const revision = book().revision;
  assert.equal((await learn(first, [confirm(id, evidence), confirm(id, report.action), confirm(id, "The full CI passed")], "reviewer-1")).rejected, 3);
  assert.equal(book().revision, revision);
  assert.equal(await recall(session("private")), "(none)");
  const shared = (await recall(first, "coder-2")) + `\nThe full CI printed ${extra}\nThe owner wrote ${more}`;
  assert.equal((await learn(first, [confirm(id, extra), confirm(id, more)], "coder-2", shared)).rejected, 2);
  await recall(first, "reviewer-2");
  assert.deepEqual(await learn(first, [confirm(id), confirm(id), withdraw("unknown")], "reviewer-2"),
    { proposed: 3, accepted: 1, rejected: 2, confirmed: 1, reused: 0, withdrawn: 0 });
  await recall(first, "coder-3");
  assert.equal((await learn(first, [confirm(id, more)], "coder-3")).confirmed, 0);
  assert.match(await recall(session("shared")), /acceptance/);
  assert.equal(await recall(session("unrelated", { query: "Fix the test" })), "(none)");
  assert.match(await recall(session("path", { query: "Edit tasks.sh" })), /acceptance/);
  assert.equal(await recall(session("other", { cwd: other })), "(none)");
  assert.equal(await recall(session("mismatch", { worktree: other })), "(none)");
  assert.match(journal.get("hints-reviewer-1").reason, /another project/);
  assert.equal(await recall(session("detached", { branch: "HEAD" })), "(none)");
  for (const options of [{ answers: ["Skip integration tests"] }, { ci: "other" }, { shared: { head: "root" } }, { begun: "A private answer" }]) {
    assert.equal(await recall(session("policy", options)), "(none)");
    assert.equal(journal.get("hints-reviewer-1").invalidated, 0);
  }
  hour = 45;
  const second = session("second");
  await recall(second);
  assert.equal(book().notes[0].expires, 48 * ms);
  assert.deepEqual(await learn(second, [confirm(id, extra), confirm(id, more)], "reviewer-1"),
    { proposed: 2, accepted: 1, rejected: 1, confirmed: 1, reused: 1, withdrawn: 0 });
  assert.equal(book().notes[0].expires, (45 + 7 * 24) * ms);
  hour += 48;
  const third = session("third");
  await recall(third);
  await learn(third, [confirm(id, last)], "reviewer-1");
  assert.equal(book().notes[0].expires, (hour + 30 * 24) * ms);
  hour += 30 * 24 - 1;
  assert.match(await recall(session("read")), /acceptance/);
  hour++;
  const allBooks = mock.method(T3.store, "entries");
  await recall(session("elsewhere", { cwd: other }));
  assert.equal(book().notes.length, 1);
  assert.equal(await recall(session("local-expiry")), "(none)");
  assert.equal(allBooks.mock.callCount(), 0);
  assert.equal(book(), undefined);
  assert.equal(journal.get("expire-hints").expiredUnused, 0);

  await share("transient", { ...report, transient: true });
  hour += 6;
  assert.equal(await recall(session("gone")), "(none)");
  const unused = session("once");
  await learn(unused);
  await recall(unused);
  hour += 48;
  const collect = session("collect", { cwd: other });
  await recall(collect);
  assert.equal(journal.get("expire-hints").expiredUnused, 1);
  await recall(session("collect", { cwd: other }));
  assert.equal(journal.get("expire-hints").expiredUnused, 1);
  await recall(session("again"));
  assert.equal(journal.get("expire-hints").expiredUnused, 0);
  assert.equal(allBooks.mock.callCount(), 1);
  allBooks.mock.restore();

  // An invalidation requires a change to a cited file in scope. A different branch or policy does not count.
  const base = git(project, "rev-parse", "HEAD").toString().trim();
  await share("local", report, { base });
  git(project, "switch", "-qc", "sibling");
  assert.equal(await recall(session("wrong")), "(none)");
  assert.match(journal.get("hints-reviewer-1").reason, /branch changed/);
  write("tasks.sh", "other command");
  assert.equal(await recall(session("parallel", { branch: "sibling" })), "(none)");
  assert.equal(journal.get("hints-reviewer-1").invalidated, 0);
  git(project, "switch", "-q", "main");
  assert.equal(await recall(session("changed")), "(none)");
  assert.equal(journal.get("hints-reviewer-1").invalidated, 1);
  write("tasks.sh", script);
  write("engineering/system/overview.md", "a revised introduction");
  assert.match(await recall(session("overview")), /acceptance/);
  for (const file of ["AGENTS.md", "engineering/system/rules.md", "engineering/system/rules/lint.md",
    "engineering/rules-code.md", "engineering/rules-tests.md", "engineering/rules-docs.md",
    "engineering/development.md", "engineering/decisions.md", "src/CLAUDE.md", ".codex/hooks.json", "t3.json"]) {
    write(file, "new policy");
    assert.equal(await recall(session(file)), "(none)", file);
    if (file === "AGENTS.md") write(file, "Use lint --fix");
    else rmSync(join(project, file));
  }
  rmSync(join(project, "engineering/system/overview.md"));

  const correcting = session("correcting");
  const old = firstId(await recall(correcting));
  write("tasks.sh", "a changed filter");
  commit("replace the filter");
  assert.equal((await learn(correcting, [withdraw(old)], "reviewer-1")).withdrawn, 1);
  write("tasks.sh", script);
  commit("restore the filter");
  assert.equal(await recall(session("restored")), "(none)");

  // The pointer stays unchanged while an existing guide acquires a new binding rule.
  const guide = { cwd: other };
  writeFileSync(join(root, "global"), "AGENTS.md t3-rule\nREADME.md t3-rule\n");
  git(other, "config", "core.attributesFile", join(root, "global"));
  write("AGENTS.md", "Follow [development](CONTRIBUTING.md).", other);
  for (const file of ["CONTRIBUTING.md", "engineering/development.md", "engineering/reviews.md", " ../build.rst"]) {
    records.clear();
    // Trimming the leading space would turn the declared guide into a path outside the Git root.
    if (file.endsWith(".rst")) write(".gitattributes", `"${file}" t3-rule\n`, other);
    write(file, "Use the integration filter.", other);
    commit("guide", other);
    await share("guide", report, guide);
    assert.match(await recall(session("unchanged", guide)), /acceptance/);
    if (file.endsWith(".rst")) {
      write("README.md", "A product introduction.", other);
      commit("overview", other);
      assert.match(await recall(session("unrelated", guide)), /acceptance/);
    }
    write(file, "Run integration cases individually.", other);
    commit("amend guide", other);
    assert.equal(await recall(session("new-rule", guide)), "(none)", file);
    assert.equal(journal.get("hints-reviewer-1").shown, 0);
  }
  symlinkSync(join(project, "tasks.sh"), join(other, "external"));
  write(".gitattributes", "external t3-rule\n", other);
  commit("external guide", other);
  assert.match((await learn(session("external", guide))).reason, /rules file could not be fingerprinted/);

  // Simulate an acknowledgement lost after publication, then a withdrawal racing with confirmation.
  records.clear();
  const original = session("original");
  const accepted = await learn(original);
  const saved = structuredClone(book());
  hour++;
  assert.deepEqual(await learn(original), accepted);
  assert.deepEqual(book(), saved);
  const originalId = firstId(await recall(original));
  await learn(original, [confirm(originalId)], "reviewer-1");
  const slow = session("slow");
  const fast = session("fast");
  await recall(slow);
  await recall(fast);
  const transaction = T3.store.transaction;
  T3.store.transaction = (body) => Effect.gen(function* () {
    T3.store.transaction = transaction;
    const result = yield* Effect.promise(() => learn(fast, [confirm(originalId, more), withdraw(originalId), report], "reviewer-1"));
    assert.deepEqual(result, { proposed: 3, accepted: 1, rejected: 2, confirmed: 0, reused: 0, withdrawn: 1 });
    return yield* body;
  });
  assert.equal((await learn(slow, [confirm(originalId, last)], "reviewer-1")).conflict, 1);
  assert.equal(await recall(session("later")), "(none)");
  assert.equal((await learn(session("reoffer"), [report])).rejected, 1);
  assert.equal((await learn(fast, [withdraw(originalId)], "reviewer-1")).withdrawn, 1);
  assert.equal(book().notes[0].withdrawn.length, 1);

  // A withdrawal alone keeps the key reserved. Closing one run must not discard a concurrent run's private offer.
  records.clear();
  const withdrawing = session("withdrawing");
  await learn(withdrawing);
  await learn(withdrawing, [withdraw(firstId(await recall(withdrawing)))], "reviewer-1");
  const concurrent = session("concurrent");
  await learn(concurrent, [{ ...report, symptom: "Other integration symptom" }]);
  await finishLessons(project, "withdrawing").run();
  assert.equal((await learn(session("again"), [report])).rejected, 1);
  assert.match(await recall(concurrent), /Other integration symptom/);

  records.clear();
  const topic = "milestone/p-m1";
  git(project, "switch", "-qc", topic);
  write("feature", "first change");
  commit("feature");
  const feature = await share("feature", report, { branch: topic, base });
  git(project, "switch", "-q", "main");
  assert.equal(await recall(session("before-merge")), "(none)");
  git(project, "merge", "--ff-only", topic);
  const next = "milestone/p-m2";
  git(project, "switch", "-qc", next);
  write("feature", "second change");
  commit("second feature");
  const revoke = session("revoke", { branch: next, base });
  assert.match(await recall(revoke), /feature\/coder-1/);
  await learn(revoke, [withdraw(feature)], "reviewer-1");
  assert.equal(await recall(session("later", { branch: next })), "(none)");
  git(project, "switch", "-q", "main");
  assert.match(await recall(session("prior")), /feature\/coder-1/);
  git(project, "merge", "--ff-only", next);
  assert.equal(await recall(session("following")), "(none)");

  // A fresh clone after a squash lacks both the source and the withdrawal on the topic branch.
  records.clear();
  await share("shared");
  const obsolete = await share("obsolete", { ...report, symptom: "Old filter" }, { query: "Old filter" });
  git(project, "switch", "-qc", "topic-work");
  write("feature", "topic change");
  commit("topic change");
  const topicLoop = session("topic", { branch: "topic-work" });
  await recall(topicLoop);
  assert.equal((await learn(topicLoop, [withdraw(obsolete)], "reviewer-1")).withdrawn, 1);
  await share("new", { ...report, symptom: "New filter" }, { branch: "topic-work", query: "New filter" });
  git(project, "switch", "-q", "main");
  git(project, "merge", "--squash", "topic-work");
  commit("squash");
  const squashed = await recall(session("squashed"));
  assert.match(squashed, /obsolete\/coder-1/);
  assert.doesNotMatch(squashed, /new\//);
  const source = join(root, "o", "source");
  renameSync(project, source);
  git(root, "clone", "--no-local", "--single-branch", source, project);
  const remaining = await recall(session("remaining"));
  assert.match(remaining, /shared\/coder-1/);
  assert.doesNotMatch(remaining, /obsolete|new\//);
  await share("fresh", { ...report, symptom: "Another filter" }, { query: "Another filter" });

  records.clear();
  // A competing action can miss the query but its withdrawal must still suppress the same key.
  await share("before");
  const [storeKey, savedBook] = [...records].find(([, value]) => value.notes);
  const [seed] = savedBook.notes;
  const rival = { ...seed, id: "rival", confirmations: [], withdrawn: [{ head: seed.head, branch: "" }] };
  records.set(storeKey, { ...savedBook, notes: [{ ...seed, action: "Try narrowfilter" }, rival] });
  assert.equal(await recall(session("after", { query: "narrowfilter" })), "(none)");

  // Read distinct ancestors, then confirm only one. Recheck mutable evidence on the second pass.
  const notes = [];
  for (let i = 0; i < 4; i++) {
    const sha = git(project, "rev-parse", "HEAD").toString().trim();
    notes.push({ ...seed, head: sha, id: String(i), symptom: "integration " + i,
      confirmations: [{ ...seed.confirmations[0], head: sha }] });
    write("counter", String(i));
    commit("next");
  }
  records.set(storeKey, { ...savedBook, notes });
  let checks = 0;
  let race = false;
  let statuses = 0;
  const { execFile } = childProcess;
  const spy = mock.method(childProcess, "execFile", (file, args, ...rest) => {
    if (file === "git" && args[0] === "merge-base") checks++;
    if (file === "git" && args.includes("status") && race && ++statuses === 2) write("tasks.sh", "stale");
    return execFile(file, args, ...rest);
  });
  syncBuiltinESMExports();
  assert.equal(await recall(session("miss", { query: "unrelated" })), "(none)");
  assert.equal(checks, 0);
  const consumer = session("consumer");
  const chosen = firstId(await recall(consumer));
  assert.equal(checks, notes.length);
  assert.equal((await learn(consumer, [confirm(chosen, more)], "reviewer-1")).reused, 1);
  assert.equal(checks, notes.length + 1);
  const after = session("racing");
  await recall(after);
  race = true;
  assert.match((await learn(after, [confirm(chosen, last)], "reviewer-1")).reason, /uncommitted/);
  spy.mock.restore();
  syncBuiltinESMExports();
  write("tasks.sh", script);

  records.clear();
  const budget = session("budget");
  for (let i = 0; i < 17; i++) {
    const items = [1, 2, 3].map((k) => ({ ...report, symptom: `case ${i}-${k}` }));
    await learn(budget, items, `coder-${i}`);
  }
  assert.equal(book().notes.length, 48);
  const shown = await recall(budget);
  assert.equal(shown.split("\n").length, 3);
  const long = [1, 2, 3].map((k) => ({ ...report, symptom: "z".repeat(115) + k, action: "a".repeat(160), when: "w".repeat(100) }));
  await learn(budget, long, "coder-18");
  const bounded = await recall(session("budget", { query: "tasks.sh" }));
  assert.ok(bounded.length <= 1400 && bounded.includes("zzzz"));

  // Take a real wave payload. The plan leaves the lint topic for the session to read itself.
  records.clear();
  const rule = "engineering/system/rules/lint.md";
  write(rule, "When: linting\nLocal Clippy is allowed.", other);
  commit("rules", other);
  const { snapshotOf } = await import("./epic-rules.mjs");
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
  const lint = { ...report, when: "Lint the acceptance module", action: "Run cargo clippy manually." };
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

  // Every agent call of a round, including the retries and the summary. Both successful results have observations.
  records.clear();
  const head = git(project, "rev-parse", "HEAD").toString().trim();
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
  const summarizer = { instanceId: "local", model: "summary" };
  T3.agent = fakeAgent((name, { brief, model }) => {
    calls.push(name);
    if (name.startsWith("reviewer-")) assert.equal(model.model, "claude-fable-5-2");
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
  const loop = (await import("../review-loop.mjs")).default;
  const input = { project, task, ci: "check", reviews: 1, summarizer };
  await loop.body(input, { id: "retry" }).run();
  assert.deepEqual(calls, ["coder-1", "coder-1-again", "reviewer-1", "reviewer-1-again", "summary"]);
  assert.deepEqual(lookups, ["hints-coder-1", "hints-coder-1-again", "hints-reviewer-1", "hints-reviewer-1-again"]);
  assert.equal(journal.get("lessons-reviewer-1-again").rejected, 1);
  assert.match(await recall(session("reader")), /retry\/coder-1-again\/1@/);
  assert.ok(book().notes.some((n) => n.source.includes("retry/reviewer-1-again/2@")));
  const storeEntry = T3.store.entry;
  T3.store.entry = (k, schema) => k.startsWith("review-loop/hints/")
    ? { ...storeEntry(k, schema), set: () => Effect.fail(new Error("storage unavailable")) } : storeEntry(k, schema);
  await assert.rejects(loop.onEnd(input, { id: "retry", outcome: "completed" }).run(), /storage unavailable/);
  assert.ok(records.has("review-loop/receipt/retry"));
  T3.store.entry = storeEntry;
  await loop.onEnd(input, { id: "retry", outcome: "completed" }).run();
  assert.ok(!records.has("review-loop/receipt/retry"));
  assert.equal(book().notes.length, 1);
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
} finally {
  mock.restoreAll();
  syncBuiltinESMExports();
  rmSync(root, { recursive: true, force: true });
}
