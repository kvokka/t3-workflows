// The stage of the hints between runs (lib/lessons.mjs): the projects `o/app` and `o/other`, one cited file with
// lines of evidence in each, a session of a run over them, and the counts each write reports, in `journal`.
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { after } from "node:test";
import { fakeStep, records } from "./runtime.mjs";
import { sandbox } from "./repos.mjs";

const { lessons } = await import("../../workflows/src/hints/hints.mjs");
// The checkouts stand under `root`, tagged `start` at their first commit.
const { dir: root, repo, cleanup } = sandbox("lessons");
after(cleanup);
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
const { fromText } = await import("../../workflows/src/engine/step.mjs");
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
const [project, other] = ["app", "other"].map((name) => repo(name, { files: { "tasks.sh": script, "AGENTS.md": "Use lint --fix" } }));
for (const cwd of [project, other]) git(cwd, "tag", "start");
// `journal`: what each step returned, read back from its text, by the step's name.
const { step } = T3;
const journal = new Map();
const record = (name, options, body) => Effect.tap(step(name, options, body), (row) =>
  Effect.sync(() => journal.set(name, row.outcome === "failed" ? row : fromText(row.value))));
T3.step = fakeStep(record);
const session = (id, { cwd = project, branch = "main", base = "start", epic, shared, worktree = cwd, query = task, answers = [], ci = "check", begun } = {}) =>
  lessons({ input: { project: cwd, epic, ci }, run: { id }, setup: { project: cwd, worktree, branch, base, shared }, task: query, answers, begun });
const recall = (who, name = "reviewer-1") => who.recall(name).run();
const learn = async (who, items = [report], name = "coder-1", brief) => {
  if (brief) who.recordBrief(brief);
  await who.learn(name, items).run();
  return journal.get(`lessons-${name}`);
};
const book = () => [...records.values()].find((v) => v.notes);
const firstId = (text) => JSON.parse(text.split("\n")[0]).id;

export {
  root, project, other, git, commit, write, task, evidence, extra, more, last, script, report, confirm, withdraw,
  step, journal, record, session, recall, learn, book, firstId,
};
