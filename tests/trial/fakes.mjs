// The scheduler and journal stay real. Substitute only the provider, a lost
// reply after the scheduler accepts a child, a barrier for a server crash,
// and the sleep of a child that waits for its parent.
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, renameSync, writeFileSync } from "node:fs";
import { basename } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { step } from "../../workflows/src/engine/step.mjs";

const home = process.env.HOME;
const path = (name) => home + "/" + name;

export const dispatch = (workflow, input, options) =>
  Effect.tap(T3.start(workflow, input, options), ({ runId }) => Effect.gen(function* () {
    if (workflow.name === "epic" && existsSync(path("lose"))) {
      renameSync(path("lose"), path("lost"));
      return yield* Effect.fail(new Error("Trial lost reply for " + runId));
    }
  }));

export const withCrash = (name, options, body) => T3.step(name, options, Effect.gen(function* () {
  if (name === "stack-1-2" && existsSync(path("armed"))) {
    renameSync(path("armed"), path("answered"));
    yield* Effect.never;
  }
  return yield* body;
}));

// T3 looks for sleeps that are over every ten seconds, half the time of a scenario.
export const nap = (name) => T3.step(name, { returns: Schema.Void }, Effect.promise(() => delay(1000)));

const answer = (name, { workspace, project, returns }) => {
  const repo = basename(project);
  if (name === "milestone-1") return {
    done: false, title: "List", task: "List orders", note: "",
    e2e: { write: "", run: { mode: "all" } },
  };
  if (name.startsWith("scout-")) return { involved: true, digest: repo };
  if (name === "plan-1") return {
    title: "List", shared: "", criteria: ["Orders listed"], seams: [],
    repos: ["platform", "api"].map((repo) => ({ repo, task: "List", done: "Listed" })),
  };
  if (name === "plan-1-review-1") return { findings: [] };
  if (name === "coder-1") {
    const common = { observations: [], ...("requests" in returns.fields && { requests: [] }) };
    if (existsSync(path("cancel"))) return { ...common, status: "blocked", report: "", question: "Which orders?" };
    const cwd = workspace.worktreePath ?? project;
    if (!cwd.startsWith(home + "/")) throw Error("Outside trial: " + cwd);
    writeFileSync(cwd + "/orders", repo + "\n", { flag: "wx" });
    execFileSync("git", ["add", "orders"], { cwd });
    execFileSync("git", ["commit", "-qm", "feat: list orders"], { cwd });
    return { ...common, status: "done", report: "Orders listed" };
  }
  if (name === "reviewer-1") return { score: 10, findings: [], review: "Listed", observations: [] };
  if (name === "summary") return "done" in returns.fields ? { done: "Listed", owner: [], details: "" } : { summary: "Listed" };
  throw Error("Unexpected session: " + name);
};

// Each session is recorded with all it is told, one JSON line in `sessions`.
export const agent = (run, name, options) => Effect.gen(function* () {
  const returns = options.returns ?? Schema.String;
  const value = yield* step(name, { returns }, Effect.sync(() => {
    const { project, model, brief } = options;
    appendFileSync(path("sessions"), JSON.stringify({ run, name, project, model: model?.model, brief }) + "\n");
    return Schema.decodeSync(returns)(answer(name, options), { onExcessProperty: "error" });
  }));
  return { outcome: "done", value, thread: { threadId: run + "-" + name } };
});
