// The actual briefs, with a disposable project, scripted CI and no live sessions.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { fakeAgent, fakeStep, records } from "../support/runtime.mjs";
import { sandbox } from "../support/repos.mjs";

const { repo, cleanup } = sandbox("briefs");
after(cleanup);
const project = repo("app", { files: { "t3.json": '{"scripts":[{"name":"ci","command":"check"}]}' } });
const git = (...args) => execFileSync("git", args, { cwd: project, encoding: "utf8", stdio: "pipe" }).trim();
const write = (file, data) => writeFileSync(join(project, file), data);
const commit = () => {
  git("add", ".");
  git("-c", "user.name=t", "-c", "user.email=t@example.org", "commit", "-qm", "change");
  return git("rev-parse", "HEAD");
};
const briefs = new Map();
const saved = new Map();
const { step } = T3;
let replay = false;
const task = "Build the order screen";
const branch = "main";
const proof = ["select integration", "select acceptance", "select regression", "select example"];
const offer = (symptom) => ({
  kind: "offer", when: "Filtering checks", symptom, action: "Try a targeted filter", files: ["runner.sh"],
  evidence: proof[0], transient: false,
});
const section = (name) => briefs.get(name).split("<hints>\n")[1].split("\n</hints>")[0];
const { lessons } = await import("../../workflows/src/hints/hints.mjs");
const { rulesOf, rulesStamp } = await import("../../workflows/src/epic/rules.mjs");
const { readPrompts } = await import("../../workflows/src/sessions/prompts.mjs");
T3.stop = (reason) => Effect.succeed(reason);
const workflow = (await import("../../workflows/review-loop.mjs")).default;
const { architect } = await import("../../workflows/src/program/architect.mjs");
const { planOf } = await import("../../workflows/src/epic/plan.mjs");
const prompts = await readPrompts("program", ["milestone", "by-loop", "by-epic"]).run();
const run = { id: "trial" };
const base = git("rev-parse", "HEAD");
const loop = (id, epic) => lessons({
  setup: { project, worktree: project, base, branch }, input: { project, epic }, task: "runner.sh", run: { id },
});
const confirm = async (id, index, epic) => {
  const who = loop(id, epic);
  const entries = (await who.recall("reviewer-1").run()).split("\n").map((s) => JSON.parse(s));
  await who.learn("reviewer-1", entries.map((h) => ({ kind: "confirm", id: h.id, evidence: proof[index] }))).run();
};
write("runner.sh", proof.join("\n"));
commit();
const plan = { title: "Build", criteria: ["Orders listed"], root: "", seams: [],
  repos: [{ repo: "root", task, done: "Orders listed", rules: [] }] };
// The planners answer with a plan, and nobody has written on the program's issue.
const planners = () => {
  T3.step = fakeStep((name, opts, body) => name === "heard" ? Effect.succeed({ comments: [], remaining: 0 }) : step(name, opts, body));
  T3.agent = fakeAgent((name, { brief }) => {
    briefs.set(name, brief);
    const value = name === "scout-root" ? { involved: true, digest: "orders" }
      : name === "plan-1" ? plan : { done: false, title: "Orders", task, note: "" };
    return { outcome: "done", value };
  });
};
const milestone = async (alone) => {
  const result = await architect({
    run, input: { root: project, goal: task + " with fixtures", epic: { planReviewers: [] } }, branch, prompts, n: 1, issue: "o/app#1",
    setup: { places: { root: project }, planning: { root: git("rev-parse", "HEAD") }, repos: {}, loop: alone, worktree: project, roadmap: "plan.md" },
  }).run();
  assert.doesNotMatch(JSON.stringify(result), /Lost ledger/);
  return section("milestone-1");
};
let epic; // the rules that the hints of the planners are stamped with

test("each session of a loop gets the hints for what came up since the one before, and nothing of the CI's output is stored", async () => {
  const origin = loop("origin");
  await origin.learn("coder-1", ["No fixtures", "Lost ledger", "Currency mismatch"].map(offer)).run();
  await confirm("origin", 1);
  const mark = "private-diagnostic";
  T3.step = fakeStep((name, opts, body) => {
    if (replay) {
      assert.ok(saved.has(name), name);
      return Effect.succeed(saved.get(name));
    }
    const effect = name === "budgets" ? Effect.succeed({ outcome: "done", value: { ci: 60, test: 10 } })
      : /^ci-\d+$/.test(name) ? Effect.succeed({
        ci: "check", head: git("rev-parse", "HEAD"), branch, phase: "ci", timedOut: false, dirty: 0, stable: true, code: name === "ci-1" ? 1 : 0,
        log: "ci.log", seconds: 1, previous: [], excerpt: name === "ci-1" ? `currency\nerror: fixtures ${mark}` : "",
      }) : step(name, opts, body);
    return Effect.tap(effect, (value) => Effect.sync(() => saved.set(name, structuredClone(value))));
  });
  T3.agent = fakeAgent((name, { brief }) => {
    if (replay) assert.equal(brief, briefs.get(name));
    briefs.set(name, brief);
    if (name === "coder-2" && !replay) {
      write("ledger.ts", "total");
      commit();
    }
    const findings = name === "reviewer-2" ? [
      { weight: "blocking", text: "Wrong currency" }, { weight: "desirable", text: "Update fixtures" },
    ] : [];
    const value = name === "summary" ? "done" : name.startsWith("coder")
      ? { status: "done", report: "done", observations: [] }
      : { score: 10, findings, review: "", observations: [] };
    return { outcome: "done", value };
  });
  await workflow.body({ project, task }, run).run();
  assert.equal(section("coder-1"), "(none)");
  assert.match(section("coder-2"), /No fixtures/);
  assert.doesNotMatch(section("coder-2"), /Currency|private-diagnostic/);
  assert.match(section("reviewer-2"), /Lost ledger/);
  assert.doesNotMatch(section("reviewer-2"), /No fixtures/);
  assert.match(section("coder-3"), /Currency mismatch/);
  assert.doesNotMatch(section("coder-3"), /No fixtures/);
  for (const name of ["coder-1", "reviewer-2"]) assert.match(briefs.get(name), /only hints applicable.*unverified/s);
  assert.doesNotMatch(briefs.get("summary"), /Try a targeted filter/);
  assert.ok(!JSON.stringify([...records]).includes(mark));
  assert.ok(!JSON.stringify(saved.get("hints-coder-2")).includes(mark));
});

test("a replay of that loop gives each session the same brief though the cited file has changed", async () => {
  write("runner.sh", "no longer valid");
  replay = true;
  await workflow.body({ project, task }, run).run();
  write("runner.sh", proof.join("\n"));
});

test("the architect of a milestone built by a loop gets a hint once enough runs confirmed it, as a row without its action, and so does the one of an epic in that root", async () => {
  planners();
  await confirm("second", 2);
  assert.equal(await milestone(true), "(none)");
  await confirm("third", 3);
  const rows = await milestone(true);
  assert.ok(rows.length <= 1400);
  assert.equal(rows.split("\n").length, 3);
  assert.deepEqual(JSON.parse(rows.split("\n")[0]), {
    repo: "root", symptom: "No fixtures", when: "Filtering checks", files: ["runner.sh"], confirmations: 2,
  });
  assert.equal(await milestone(false), rows);
});

test("the architects of an epic and of its milestone get the same lasting hints, and nobody else of the planning does", async () => {
  planners();
  records.clear();
  epic = { repo: "root", rulesRoot: project, rulesStamp: rulesStamp(await rulesOf(project).run()) };
  const stable = loop("epic", epic);
  await stable.learn("coder-1", [offer("Repeated omission"), { ...offer("Passing failure"), transient: true }]).run();
  for (const [i, id] of ["epic", "next", "later"].entries()) await confirm(id, i + 1, epic);
  const log = [];
  const planning = await planOf({
    run, input: { root: project, planReviewers: [] }, branch, task, names: ["root"], places: { root: { path: project, base } },
    prompts: await readPrompts("epic", ["scout", "architect"]).run(),
    repos: { root: { path: project, base, about: "the product" } }, about: () => "", inRepo: () => ({}), worktrees: () => Effect.void, log,
  }).run();
  assert.match(section("plan-1"), /Repeated omission/);
  assert.equal(section("plan-1"), await milestone(false));
  assert.doesNotMatch(briefs.get("plan-1"), /Passing failure|Try a targeted filter|select example|coder-1/);
  assert.doesNotMatch(JSON.stringify([briefs.get("scout-root"), log, planning]), /Repeated omission/);
});

test("a changed file stops the planning of that milestone without a hint, and a withdrawn hint is gone from it", async () => {
  planners();
  write("runner.sh", "changed");
  await assert.rejects(milestone(false), /Expected a clean main/);
  assert.equal(section("milestone-1"), "(none)");
  write("runner.sh", proof.join("\n"));
  const retract = loop("withdraw", epic);
  const note = (await retract.recall("coder-1").run()).split("\n").map((s) => JSON.parse(s)).find((h) => h.symptom === "Repeated omission");
  await retract.learn("coder-1", [{ kind: "withdraw", id: note.id, evidence: "not applicable" }]).run();
  assert.equal(await milestone(false), "(none)");
});

test("the successful attempt owns the write, and the original thread the displayed IDs and evidence", async () => {
  T3.ask = (name) => Effect.succeed({ value: name.startsWith("owner-")
    ? { choice: "stop" } : { choice: "again", reason: proof[3] } });
  T3.step = fakeStep((name, opts, body) => {
    if (name === "budgets") return Effect.succeed({ outcome: "done", value: { ci: 60, test: 10 } });
    assert.doesNotMatch(name, /^hints-coder-1-again/);
    return step(name, opts, body);
  });
  for (const evidence of proof.slice(1)) {
    records.clear();
    const id = "repair";
    await loop(id).learn("previous", ["No fixtures", "Lost ledger", "Currency mismatch"].map(offer)).run();
    const notes = () => [...records.values()].find((row) => row.notes).notes;
    const hidden = notes().find((h) => h.symptom === "Currency mismatch").id;
    T3.agent = fakeAgent((name, { brief, thread }) => {
      if (name === "summary") return { outcome: "done", value: "done" };
      if (name === "coder-1") {
        briefs.set(name, brief);
        assert.doesNotMatch(section(name), /Currency/);
        return { outcome: "failed", thread: { threadId: "original" }, reason: "the agent did not return a result: missing" };
      }
      assert.equal(thread.threadId, "original");
      assert.match(brief, /select example/);
      const [first, second] = section("coder-1").split("\n").map((s) => JSON.parse(s));
      const withdraw = (id) => ({ kind: "withdraw", id, evidence: "The runner changed" });
      return { outcome: "done", value: {
        status: "blocked", question: "Proceed?", report: "",
        observations: [withdraw(first.id), withdraw(hidden), { kind: "confirm", id: second.id, evidence }],
      } };
    });
    await workflow.body({ project, task: `Check fixtures and ledger. ${proof[2]}` }, { id }).run();
    const receipt = records.get(`review-loop/receipt/${id}`);
    assert.equal(receipt.name, "lessons-coder-1-again");
    assert.equal(receipt.counts.withdrawn, 1);
    assert.equal(notes().find((h) => h.id === hidden).withdrawn.length, 0);
    assert.equal(receipt.counts.confirmed, Number(evidence === proof[1]));
  }
});
