// The stage of the hints between runs. `stage()` gives a scenario an empty store and projects of its own, `project` and
// `other`, each on `main` with lines of evidence in the file that `report` cites, tagged `start` at the first commit.
// `session` is a run over one of them, and `journal` holds what each step that can fail returned last, by its name, such
// as the counts of a write.
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { after } from "node:test";
import { GATE, sandbox } from "./repos.mjs";
import { commands, fakeStep, git, records } from "./runtime.mjs";

const { fromText } = await import("../../workflows/src/engine/step.mjs");
const { hintsOf } = await import("../../workflows/src/hints/hints.mjs");
const { dir: root, repo, cleanup } = sandbox("hints");
after(cleanup);

const task = "Verify integration filters with the acceptance suite";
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

const { step } = T3;
const journal = new Map();
const record = (name, options, body) => Effect.tap(step(name, options, body), (said) => Effect.sync(() => {
  const row = typeof said === "string" && said.startsWith("outcome: ") ? fromText(said) : said; // of a step that can ask a person
  if (row?.outcome) journal.set(name, row.outcome === "failed" ? row : typeof row.value === "string" ? fromText(row.value) : row.value);
}));

let project, other;
let scenarios = 0;
const stage = () => {
  records.clear();
  journal.clear();
  commands.on = null;
  T3.step = fakeStep(record);
  scenarios++;
  const files = { "tasks.sh": script, "AGENTS.md": "Use lint --fix", "t3.json": GATE };
  [project, other] = ["app", "other"].map((name) => repo(`${name}-${scenarios}`, { files }));
  for (const cwd of [project, other]) git(cwd, "tag", "start");
};

const write = (name, text, cwd = project) => {
  mkdirSync(dirname(join(cwd, name)), { recursive: true });
  writeFileSync(join(cwd, name), text);
};
const commit = (message, cwd = project) => {
  git(cwd, "add", ".");
  git(cwd, "commit", "-qm", message);
  return git(cwd, "rev-parse", "HEAD");
};
const session = (id, { cwd = project, by = cwd, worktree = cwd, branch = "main", base = "start", ci, parent, query = task } = {}) =>
  ({ worktree, ...hintsOf({ input: { project: by, ci, parent }, run: { id }, setup: { project: cwd, worktree, branch, base }, task: query }) });
const recall = async (who, name = "reviewer-1") => (await who.recall(name).run()).text;
// `commit`: the one the session saw.
const learn = async (who, items = [report], name = "coder-1", brief, commit = git(who.worktree, "rev-parse", "HEAD")) => {
  if (brief) who.recordBrief(brief);
  await who.learn(name, items, commit).run();
  return journal.get(`lessons-${name}`);
};
// The hints of a brief, as the session reads them.
const rowsOf = (text) => text === "(none)" ? [] : text.split("\n").map((row) => JSON.parse(row));
const firstId = (text) => rowsOf(text)[0].id;
const books = () => [...records].filter(([, value]) => value.notes);
const book = () => books()[0]?.[1];

export {
  root, repo, stage, project, other, write, commit, task, evidence, extra, more, last, script, report, confirm, withdraw,
  journal, session, recall, learn, rowsOf, firstId, books, book,
};
