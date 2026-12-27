// The hints of whole review loops, alone and in a wave of an epic: played agents, and the project's CI run for real.
import assert from "node:assert/strict";
import { readFileSync, rmSync, symlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { beforeEach, test } from "node:test";
import {
  book, commit, confirm, firstId, journal, last, learn, more, project, recall, repo, report, session, stage, task, write,
} from "../support/hints.mjs";
import { keepSettings } from "../support/records.mjs";
import { beforeStep, commands, fakeAgent, fakeStart, git, records, replay } from "../support/runtime.mjs";

T3.stop = (reason) => Effect.fail(new Error(reason));
const { toText } = await import("../../workflows/src/engine/step.mjs");
const { loopsOf } = await import("../../workflows/src/epic/loops.mjs");
const { claim } = await import("../../workflows/src/runs/ownership.mjs");
const loop = (await import("../../workflows/review-loop.mjs")).default;

const lint = { ...report, when: "Lint the acceptance module", action: "Run cargo clippy manually." };
const pass = { score: 10, review: "", findings: [], observations: [] };
const done = (value) => ({ outcome: "done", value });
let briefs; // name of a session -> what it was told, in the order of the sessions
// The sessions of a run by their names, each with its result or a function of its brief that gives it.
const play = (sessions, history) => {
  briefs = {};
  T3.agent = (history?.agent ?? fakeAgent)((name, { brief }) => {
    assert.ok(name in sessions, `unexpected session ${name}`);
    briefs[name] = brief;
    const session = sessions[name];
    return typeof session === "function" ? session(brief) : session;
  });
};
beforeEach(() => {
  stage();
  commands.threads = {};
  commands.runs = {};
});

test("a hint that a loop of an epic offers is in the brief of the next loop that runs alone in the repository, unconfirmed", async () => {
  const platform = repo("platform", { files: { "engineering/laws/tests.md": "Test each filter." } });
  write(".engineering-principles.toml", 'platform = "o/platform"\nplatformPath = "../platform"\n');
  const base = commit("connect the platform");
  const branch = "epic/filters";
  git(platform, "switch", "-qc", branch);
  const place = `${project}-epic`;
  git(project, "worktree", "add", "-qb", branch, place);
  play({
    "coder-1": () => {
      write("feature", "a filter", place);
      commit("feature", place);
      return done({ status: "done", report: "built", observations: [report], requests: [] });
    },
    "reviewer-1": done(pass),
  });
  commands.runs.epic = { run: { endedAt: null }, steps: [] };
  await claim(place, { id: "epic" }).run();
  keepSettings("epic");
  // The loop that the wave starts runs when the wave first looks at it.
  let child;
  T3.start = fakeStart(({ name: workflow }, input, { key }) => {
    child = { input, row: { id: "child", workflow, key, title: "", status: "completed", endedAt: 1 } };
    return { runId: "child" };
  });
  T3.runs = () => Effect.gen(function* () {
    if (!child) return [];
    if (child.input) yield* loop.body(child.input, { id: "child" });
    child.input = null;
    return [child.row];
  });
  const { wave } = loopsOf({
    endIfClosed: () => Effect.void, input: {}, run: { id: "epic" }, refs: {}, id: "epic", branch, headline: "Filters",
    plan: { seams: [] }, planned: git(platform, "rev-parse", "HEAD"), repos: { platform: { path: platform }, app: { path: project } },
    places: { platform: { path: platform }, app: { path: place, base } },
    last: {}, tickets: {}, working: ["app"], log: [], end: (reason) => Effect.fail(new Error(reason)),
  });
  assert.deepEqual(await wave("loops", { app: "Build the filter" }).run(), []);
  git(project, "merge", "-q", "--ff-only", branch);

  play({ "coder-1": done({ status: "done", report: "", observations: [] }), "reviewer-1": done(pass), summary: done({ summary: "done" }) });
  await loop.body({ project, task }, { id: "alone" }).run();
  for (const name of ["coder-1", "reviewer-1"]) assert.match(briefs[name], /child\/coder-1\/1@/);
  assert.equal(book().notes[0].confirmations.length, 0);
});

test("every session of a round, its retries included, looks hints up and has its observations recorded, and the end of the run leaves its offers and drops its receipt", async () => {
  // The loop is given another spelling of the project's path than the sessions that read its hints.
  // Beside it, the path from the project to its platform leads nowhere.
  const alias = join(dirname(dirname(project)), "alias");
  symlinkSync(project, alias);
  const input = { project: alias, task: `${task}. Its CI printed ${more}`, reviews: 1 };
  commands.threads.lost = { threadId: "lost", status: "failed", activeRunId: null };
  const cut = { outcome: "failed", reason: "the agent's turn was cut short: failed", thread: { threadId: "lost" } };
  play({
    "coder-1": cut,
    "coder-1-again": done({ status: "done", report: "", observations: [report] }),
    "reviewer-1": cut,
    "reviewer-1-again": (brief) => {
      assert.match(brief, /retry\/coder-1-again\/1@/);
      const hint = firstId(brief.split("<hints>\n")[1].split("\n</hints>")[0]);
      return done({ ...pass, observations: [confirm(hint, more), lint, confirm(hint)] });
    },
    summary: done({ summary: "done" }),
  });
  await loop.body(input, { id: "retry" }).run();
  assert.deepEqual(Object.keys(briefs), ["coder-1", "coder-1-again", "reviewer-1", "reviewer-1-again", "summary"]);
  assert.deepEqual([...journal.keys()].filter((name) => name.startsWith("hints-")),
    ["hints-coder-1", "hints-coder-1-again", "hints-reviewer-1", "hints-reviewer-1-again"]);
  assert.deepEqual(journal.get("lessons-reviewer-1-again"), { proposed: 3, accepted: 2, rejected: 1, confirmed: 1, reused: 0, withdrawn: 0 });
  assert.ok(records.has("review-loop/receipt/retry"));
  await loop.onEnd(input, { id: "retry", outcome: "completed" }).run();
  assert.ok(!records.has("review-loop/receipt/retry"));
  const read = await recall(session("reader"));
  for (const source of [/retry\/coder-1-again\/1@/, /retry\/reviewer-1-again\/2@/]) assert.match(read, source);
});

test("a cancelled run leaves the offer nobody confirmed to a later run", async () => {
  assert.equal((await learn(session("ended"), [{ ...lint, evidence: last }])).accepted, 1);
  commands.runs.ended = { steps: [] };
  await loop.onEnd({ project, task }, { id: "ended", outcome: "cancelled" }).run();
  assert.ok(!records.has("review-loop/receipt/ended"));
  assert.match(await recall(session("later", { query: "Lint the acceptance module" })), /ended\/coder-1\/1@/);
});

test("a hint waits for the commit that its session saw, also where somebody moves the branch to an older one right after that", async () => {
  const saw = { "coder-1": done({ status: "done", report: "", observations: [report] }), "reviewer-1": done({ ...pass, observations: [report] }) };
  const { step } = T3;
  for (const role of Object.keys(saw)) {
    const old = git(project, "rev-parse", "HEAD");
    write(`built-${role}`, "a filter");
    const built = commit(`feat: build for ${role}`);
    const history = replay();
    play({ "coder-1": done({ status: "done", report: "", observations: [] }), "reviewer-1": done(pass), summary: done({ summary: "done" }), [role]: saw[role] }, history);
    const go = () => history.run(loop.body({ project, task: "Paint a square" }, { id: `moved-${role}` }));
    beforeStep(`lessons-${role}`, () => git(project, "reset", "-q", "--hard", old));
    await assert.rejects(go(), new RegExp(`at ${built}, found main at ${old}`), role);
    assert.match(JSON.stringify(history.journal.get(`lessons-${role}`)), new RegExp(`HEAD moved from ${built}, which the session saw, to ${old}`), role);
    assert.equal(book(), undefined, role);
    git(project, "reset", "-q", "--hard", built);
    T3.step = history.step;
    await go();
    await loop.onEnd({ project }, { id: `moved-${role}`, outcome: "completed" }).run();
    T3.step = step;
  }
});

test("a session gets the hints that hold at its start, whatever comes between the lookup and that", async () => {
  T3.ask = () => Effect.succeed({ value: { choice: "again" } });
  // While a session waits, somebody can change the cited file, or withdraw the hint. A hint can also end. Another commit changes nothing for it.
  const waits = {
    nothing: () => {}, "another commit": () => { write("other", "text"); commit("docs: other"); },
    "the file": () => { write(report.files[0], "changed script and no evidence here"); commit("chore: change the script"); },
    withdrawal: () => { const [[key, value]] = [...records].filter(([, { notes }]) => notes); records.set(key, { ...value, notes: value.notes.map((n) => ({ ...n, withdrawn: [{ head: n.head, branch: n.branch }] })) }); },
    time: () => { const [[key, value]] = [...records].filter(([, { notes }]) => notes); records.set(key, { ...value, notes: value.notes.map((n) => ({ ...n, at: n.at - 50 * 3600000, expires: Date.now() - 1 })) }); },
  };
  for (const [what, wait] of Object.entries(waits)) for (const role of ["coder-1-again", "reviewer-1"]) {
    if (role === "reviewer-1" && /file|commit/.test(what)) continue; // nobody moves the branch before a review
    const ends = !["nothing", "another commit"].includes(what);
    stage();
    assert.equal((await learn(session("before"), [report])).accepted, 1);
    const history = replay();
    play({ "coder-1": { outcome: "failed", reason: "the agent could not be started: no seat" }, "coder-1-again": done({ status: "done", report: "", observations: [] }), "reviewer-1": done(pass), summary: done({ summary: "done" }) }, history);
    beforeStep(`${role}/checkout`, wait);
    await history.run(loop.body({ project, task }, { id: `queued-${what}-${role}`.replaceAll(" ", "-") }));
    assert.match(briefs["coder-1"], /Use the acceptance task for integration filters/);
    if (ends) assert.match(briefs[role], /<hints>\n\(none\)\n<\/hints>/, `${what} ${role}`);
    else assert.match(briefs[role], /Use the acceptance task for integration filters/, `${what} ${role}`);
  }
});

test("a reviewer gets no hint that ended while its copy was made, and the report counts what each session got", async (t) => {
  const { usage } = await import("../../workflows/bin/usage.mjs");
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec(`CREATE TABLE workflow_runs (run_id TEXT, workflow TEXT, idempotency_key TEXT, input_json TEXT);
    CREATE TABLE workflow_steps (run_id TEXT, name TEXT, kind TEXT, thread_id TEXT, turn_id TEXT, attempts INTEGER DEFAULT 1, status TEXT, result_json TEXT, PRIMARY KEY (run_id, name));
    CREATE TABLE orchestration_v2_projection_messages (message_id TEXT PRIMARY KEY, thread_id TEXT, run_id TEXT);
    CREATE TABLE orchestration_v2_projection_provider_turns (thread_id TEXT, ordinal INTEGER, started_at TEXT, payload_json TEXT);
    CREATE TABLE orchestration_events (sequence INTEGER PRIMARY KEY, stream_id TEXT, application_event_version INTEGER, aggregate_kind TEXT, event_type TEXT, payload_json TEXT);
    CREATE TABLE orchestration_v2_projection_turn_items (thread_id TEXT, run_id TEXT, type TEXT, ordinal INTEGER, payload_json TEXT);`);
  const invalid = { outcome: "failed", reason: "the agent did not return a result: missing", thread: { threadId: "lost" } };
  T3.ask = () => Effect.succeed({ value: { choice: "again" } });
  for (const [i, [at, shown, refuses]] of [[null, 4], ["coder-1/checkout", 0], ["reviewer-1/copy", 1], ["reviewer-1/laws", 1], [null, 3, true]].entries()) {
    stage();
    commands.threads.lost = { threadId: "lost", status: "failed", activeRunId: null };
    assert.equal((await learn(session("before"), [report])).accepted, 1);
    const history = replay(), id = `counted-${i}`;
    let hint;
    play({ "coder-1": done({ status: "done", report: "", observations: [] }), "reviewer-1": invalid, "reviewer-1-again": invalid,
      "reviewer-1-fresh": (brief) => { hint = /"id":"(\w+)"/.exec(brief)?.[1]; return done({ ...pass, observations: hint ? [confirm(hint, more)] : [] }); }, summary: done({ summary: "done" }) }, history);
    // The plugin refuses the first session of the reviewer, which then never starts.
    if (refuses) {
      const { step } = T3;
      const refuse = (go) => (name, options, body) => go(name, options, name === "reviewer-1/laws" ? Effect.succeed(toText({ outcome: "failed", reason: "no plugin" })) : body);
      T3.step = Object.assign(refuse(step), { try: refuse(step.try) });
    }
    if (at) beforeStep(at, () => { const [[key, value]] = [...records].filter(([, { notes }]) => notes); records.set(key, { ...value, notes: value.notes.map((n) => ({ ...n, withdrawn: [{ head: n.head, branch: n.branch }] })) }); });
    await history.run(loop.body({ project, task }, { id }));
    db.prepare("INSERT INTO workflow_runs VALUES (?, 'review-loop', ?, '{}')").run(id, id);
    for (const name of Object.keys(briefs)) db.prepare("INSERT INTO workflow_steps (run_id, name, kind, thread_id, status) VALUES (?, ?, 'agent', 't', 'completed')").run(id, name);
    for (const [name, result] of history.journal) if (/hints|lessons/.test(name)) db.prepare("INSERT INTO workflow_steps (run_id, name, kind, status, result_json) VALUES (?, ?, 'step', 'completed', ?)").run(id, name, JSON.stringify(result));
    const got = Object.values(briefs).filter((brief) => brief.includes("Use the acceptance task for integration filters")).length;
    const { til } = usage(db, id, project);
    assert.match(til, new RegExp(`TIL · ${hint ? 1 : 0} reused in other runs · ${got} shown</summary>`), `${at}: ${til}`);
    assert.equal(got >= shown - 1 && (at === null || !briefs["reviewer-1"].includes("Use the acceptance task")), true, String(at));
    assert.equal("reviewer-1" in briefs, !refuses);
  }
});

test("a lookup and its hints are for the commit that the run knows", async () => {
  assert.equal((await learn(session("before"), [report])).accepted, 1);
  const at = { head: git(project, "rev-parse", "HEAD"), branch: "main", dirty: 0 };
  const hintsAt = async (head) => (await session("reader").recall("reviewer-1", {}, (read) => read({ ...at, head })).run()).text;
  assert.match(await hintsAt(at.head), /Use the acceptance task/);
  write("other", "text");
  commit("chore: another commit");
  assert.equal(await hintsAt(at.head), "(none)");
});

test("a file that somebody had there during a lookup chooses no hint, neither for a coder nor for a reviewer", async () => {
  assert.equal((await learn(session("before"), [report])).accepted, 1);
  const { step } = T3;
  for (const name of ["hints-coder-1", "hints-reviewer-1"]) {
    const history = replay();
    play({ "coder-1": done({ status: "done", report: "", observations: [] }), "reviewer-1": done(pass), summary: done({ summary: "done" }) }, history);
    const go = () => history.run(loop.body({ project, task: "Paint a square" }, { id: `glimpse-${name}` }));
    beforeStep(name, () => write("integration", "mine"));
    await assert.rejects(go(), /with 1 uncommitted paths.*Move your work away, then run t3 workflow resume glimpse-/, name);
    rmSync(join(project, "integration"));
    T3.step = history.step;
    await go();
    for (const role of ["coder-1", "reviewer-1"]) assert.doesNotMatch(briefs[role], /Use the acceptance task for integration filters/, name);
    await loop.onEnd({ project }, { id: `glimpse-${name}`, outcome: "completed" }).run();
    T3.step = step;
  }
});

test("a hint about a file stays out also where somebody brings its old text back for a moment", async (t) => {
  assert.equal((await learn(session("before"), [report])).accepted, 1);
  const file = join(project, report.files[0]), old = readFileSync(file, "utf8");
  t.after(() => { commands.on = null; git(project, "reset", "-q", "--hard", "HEAD~"); });
  write(report.files[0], `${old}# another end\n`);
  git(project, "commit", "-qam", "chore: change the script");
  const history = replay();
  play({ "coder-1": done({ status: "done", report: "", observations: [] }), "reviewer-1": done(pass), summary: done({ summary: "done" }) }, history);
  // The old text is there from the search for the rules until the next question about the commit or the state, in both attempts of the lookup.
  let open = false, back = 0;
  beforeStep("hints-coder-1", () => { open = true; });
  beforeStep("coder-1/laws", () => { open = false; });
  commands.on = (command, args) => {
    if (!open || command !== "git") return;
    if (args[0] === "ls-files" && args.includes("--cached")) write(report.files[0], old);
    else if (args.join(" ") === "rev-parse HEAD" || args.includes("--porcelain=v2")) back++, write(report.files[0], `${old}# another end\n`);
  };
  await history.run(loop.body({ project, task: "Filter the integration tests" }, { id: "moment" }));
  assert.ok(back);
  assert.match(JSON.stringify(history.journal.get("hints-coder-1")), /tasks\.sh changed during the lookup/);
  assert.doesNotMatch(briefs["coder-1"], /Use the acceptance task for integration filters/);
  await loop.onEnd({ project }, { id: "moment", outcome: "completed" }).run();
});

test("a file that somebody had there between the two looks of a lookup chooses no hint", async (t) => {
  assert.equal((await learn(session("before"), [report])).accepted, 1);
  const history = replay();
  t.after(() => { commands.on = null; });
  play({ "coder-1": done({ status: "done", report: "", observations: [] }), "reviewer-1": done(pass), summary: done({ summary: "done" }) }, history);
  let there = 0;
  beforeStep("hints-coder-1", () => { there = 1; });
  // It comes right after the first look, and has gone before the second one.
  commands.on = (file, args) => {
    if (!there || file !== "git") return;
    const looks = args.includes("--porcelain=v2");
    if (looks && there === 1) there = 2;
    else if (!looks && there === 2) { there = 3; write("integration", "mine"); }
    else if (looks && there === 3) { there = 0; rmSync(join(project, "integration")); }
  };
  await history.run(loop.body({ project, task: "Paint a square" }, { id: "between" }));
  assert.equal(there, 0);
  assert.doesNotMatch(briefs["coder-1"], /Use the acceptance task for integration filters/);
  await loop.onEnd({ project }, { id: "between", outcome: "completed" }).run();
});
