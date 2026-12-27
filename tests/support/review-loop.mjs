// The stage of a whole review loop: scripted agents, CI results and snapshots of the tree in place of T3. `run` plays
// one loop of the run `loop-test`. It leaves what its sessions were told in `briefs`, its sessions and checks in
// `calls` and what a session had to correct in `corrections`. `steps` holds the results the scenario gave its steps. A
// run that stops gives its reason. Each test starts with an empty store, no thread at work and no answer of the owner.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, beforeEach } from "node:test";
import { keepSettings } from "./records.mjs";
import { sandbox } from "./repos.mjs";
import { assertReviewBrief, commands, fakeAgent, fakeStep, git, records, threadShow, validate } from "./runtime.mjs";

const { ciOfProject, gateOf } = await import("../../workflows/src/ci/ci.mjs");
const { dir: root, repo, cleanup } = sandbox("loop");
after(cleanup);
process.env.TMPDIR = root;
const project = repo("paint");
const owner = { answers: [] }; // what the owner answers, in order
beforeEach(() => {
  records.clear();
  commands.threads = {};
  owner.answers = [];
});
let previous;
const writeGate = (command) => {
  if (command === previous) return;
  writeFileSync(join(project, "t3.json"), JSON.stringify({ scripts: [{ name: "ci", command }] }));
  git(project, "add", "t3.json");
  git(project, "commit", "-qm", "test: update gate");
  previous = command;
};
const blocked = { status: "blocked", question: "Which colour?", report: "", observations: [] };
const done = { status: "done", report: "ready", observations: [] };
const feedback = { ...done, status: "ci", report: "check the palette" };
const pass = { score: 9, findings: [], review: "", observations: [] };
const low = { ...pass, score: 8 };
const bug = { ...pass, findings: [{ weight: "blocking", text: "wrong colour" }] };
const clean = { branch: "main", head: "h", dirty: 0 };
const green = { ...clean, left: clean, ci: "check", stable: true, code: 0, timedOut: false, seconds: 1, log: "ci.log", excerpt: "" };
const red = { ...green, code: 1, excerpt: "bad brush" };
const suggestion = { ...low, findings: [{ weight: "desirable", text: "name the palette" }] };
const moved = { ...clean, head: "new" };
// With one new path, whose file is not there, as `tree` tells it from others.
const edited = { ...clean, dirty: 1, work: [createHash("sha256").update("? edit\0gone").digest("hex").slice(0, 16) + " ?? edit"] };
// What an epic hands the loop of one of its repositories.
const epic = { id: "art", repo: "paint", working: ["paint", "client", "palette"], platform: "/platform", gaps: [] };
const parent = { run: "parent", key: "child", tag: "art", branch: "main", epic };
// The models of the settings nobody changed.
const models = {
  coder: { instanceId: "codex", model: "gpt-6.3-astra", options: [{ id: "reasoningEffort", value: "high" }] },
  reviewer: { instanceId: "claudeAgent", model: "opus", options: [{ id: "effort", value: "high" }] },
  summary: { instanceId: "codex", model: "gpt-6.1-terra", options: [{ id: "reasoningEffort", value: "high" }] },
};
const { step } = T3;
let slot;
T3.within = (pool, { limit }, body) => Effect.gen(function* () {
  assert.equal(slot, undefined);
  assert.equal(limit, pool === "project-ci" ? 2 : 4);
  slot = pool;
  return yield* Effect.ensuring(body, Effect.sync(() => { slot = undefined; }));
});
class Stopped {
  constructor(reason) { this.reason = reason; }
}
T3.stop = (reason) => Effect.sync(() => { throw new Stopped(reason); });
// A question holds no slot while it waits.
T3.ask = () => Effect.sync(() => {
  assert.equal(slot, undefined);
  return owner.answers.shift();
});

let briefs, sessions, steps, calls, corrections, override;
let stands; // the tree of the checkout, as the last step gave it
T3.step = fakeStep((name, options, body) => {
  if (/^(ci-\d+|check-\d+-\d+)$/.test(name)) {
    assert.equal(slot, "project-ci");
    calls.push(name);
  }
  if (name.includes("/diagnosis-")) return Effect.succeed({ dead: false, details: "invalid output" });
  if (steps[name] instanceof Error) return Effect.fail(steps[name]);
  if (name.startsWith("candidate-")) {
    const at = stands = steps[name] ?? clean; // the tree that the coder left
    return Effect.succeed({ at, ...(at.branch !== clean.branch && { problem: `Expected ${clean.branch}, found ${at.branch}` }) });
  }
  if (name in steps) {
    if (/^(?:ready|tree|gate-tree|end-tree)\b/.test(name)) stands = steps[name];
    return Effect.succeed(steps[name]);
  }
  // The commits of the stage are made up, and the project has its gate at its own.
  if (/^(?:ci-command|gate-\d+)$/.test(name)) return Effect.catch(Effect.map(name === "ci-command" ? ciOfProject(project, "HEAD") : gateOf(project, "HEAD", override), (value) => ({ outcome: "done", value })),
    ({ message }) => Effect.succeed({ outcome: "failed", reason: message }));
  if (name.startsWith("handoff/")) return Effect.succeed(true);
  if (name === "host") return Effect.succeed({ outcome: "done", value: "ready" });
  if (/\/checkout(?:\/\w+)?$/.test(name)) return Effect.succeed({ id: "" });
  if (name.endsWith("/copy-gone")) return Effect.succeed(null);
  if (/\/laws(?:-after)?$/.test(name)) return Effect.succeed({ outcome: "done", value: null });
  if (name.endsWith("/left")) return Effect.succeed(clean);
  if (name.endsWith("/copy")) return Effect.succeed(join(root, name)); // the commits of the stage are made up
  if (/^(ready|tree|gate-tree)-/.test(name)) return Effect.succeed(stands = clean);
  if (/^ci-\d+$/.test(name)) return Effect.succeed({ ...green, ci: override ?? JSON.parse(readFileSync(join(project, "t3.json"))).scripts[0].command });
  if (name.startsWith("hints-")) return Effect.succeed({ outcome: "done", value: { shown: 0, invalidated: 0, hints: [] } });
  return step(name, options, body);
});
T3.agent = fakeAgent((name, { brief, model, thread, returns }) => {
  assert.equal(slot, "loop-session");
  calls.push(name);
  assert.ok(brief.length <= 120_000, `${name}: ${brief.length}`);
  briefs[name] = brief;
  const role = name.split("-")[0];
  if (thread) {
    assert.equal(thread.threadId, name.split("-again")[0]);
    assert.equal(model, undefined);
    assert.doesNotMatch(brief, /paint it|\[EP/);
  } else {
    assert.deepEqual(model, models[role]);
    assert.ok(brief.startsWith(role === "summary" ? "[EP: utility]\n" : "[EP: coder]\n"), brief.slice(0, 80));
  }
  if (name === "summary" && typeof sessions.summary === "function") return sessions.summary();
  if (name === "summary") return sessions.summary ?? { outcome: "done", value: { summary: "the summary" } };
  if (!thread && role === "reviewer") {
    const saved = /^Read the complete instructions and evidence in `([^`]+)`/m.exec(brief);
    assertReviewBrief(saved ? readFileSync(saved[1], "utf8") : brief);
  }
  assert.equal("checks" in returns.fields, role === "coder");
  assert.ok(name in sessions, `unexpected session ${name}`);
  const session = sessions[name];
  if (session?.outcome === "failed") return session;
  if (typeof session === "function") return { outcome: "done", value: session() };
  if (!session) return { outcome: "failed", reason: "the agent did not return a result: its turn ended with none accepted" };
  // A turn can correct earlier submissions before its final answer.
  if (!Array.isArray(session)) return { outcome: "done", value: session };
  for (const value of session.slice(0, -1)) {
    const problem = validate(returns, value, { onExcessProperty: "error" });
    if (problem === true) return { outcome: "done", value };
    corrections.push(problem);
  }
  return { outcome: "done", value: session.at(-1) };
});
// Engineering Principles is not installed. The only other command of a run is the read of its tree.
commands.on = (file, args, opts) => {
  if (file === "claude" || threadShow(file, args)) return;
  assert.equal(file, "git");
  assert.equal(opts.cwd, project);
  assert.ok(args.includes("--porcelain=v2"));
  const { head, branch, dirty } = stands;
  return `# branch.oid ${head}\0# branch.head ${branch}\0${dirty ? "? edit\0" : ""}`;
};
const loop = (await import("../../workflows/review-loop.mjs")).default;
const { Kept, keptKey } = await import("../../workflows/src/loop/continue.mjs");
const saved = T3.store.entry(keptKey("loop-test"), Kept);
const setup = { base: "b", branch: "main", worktree: project, project, common: join(project, ".git"), at: clean };
const run = (agents, results = {}, input = {}) => {
  writeGate("check");
  briefs = {};
  calls = [];
  corrections = [];
  sessions = agents;
  stands = clean;
  override = input.ci;
  steps = {
    setup: { outcome: "done", value: setup },
    budgets: { outcome: "done", value: { ci: 900, test: 20 } },
    "end-head": clean.head,
    "end-tree": clean,
    ...results,
  };
  if (input.parent) keepSettings(input.parent.run);
  return loop.body({ project, task: "paint it", ...input }, { id: "loop-test" }).run()
    .catch((cause) => cause instanceof Stopped ? cause.reason : Promise.reject(cause));
};
// A run that goes on from an ended one, which left `kept`.
const goOn = (agents, kept, results = {}, input = {}) =>
  run(agents, { inherit: { outcome: "done", value: { ended: "stopped", ...kept } }, ...results }, { continue: "previous", ...input });

export {
  project, setup, saved, run, goOn, writeGate, owner, briefs, steps, calls, corrections,
  blocked, done, edited, feedback, pass, bug, clean, green, red, moved, suggestion, epic, parent,
};
