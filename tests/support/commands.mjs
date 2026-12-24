// The commands on an issue (github-comment.mjs), whole, with GitHub and the engine played for tests/commands/. A test
// sets the scene: what GitHub shows of the issue (`stage.issue`), who the project trusts (`stage.trusted`) and the runs
// T3 knows (`stage.runs`). It sends a comment with `on(body)` and reads in `stage.calls` what the command did.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { GATE, mapOf, sandbox } from "./repos.mjs";
import { commands, fakeStart, git, records, refused as failed } from "./runtime.mjs";

const { dir: home, repo, cleanup: removeFiles } = sandbox("commands"); // the worktrees of the epics go there
export { home, removeFiles };
export const stage = { issue: null, runs: [], calls: [], trusted: null };
const cancelled = new Set();
export const cleanup = new Map();
export const replies = () => stage.calls.filter(([what]) => what === "reply").map(([, body]) => body);
export const did = () => stage.calls.map(([what]) => what);
export const startedWith = () => stage.calls.find(([what]) => what === "start")?.[2];
let said;
// T3 shows each run of the scenario, cancelled and cleaned up as the scenario left it, and wakes a paused one.
commands.on = (file, args) => {
  if (file !== "t3") return;
  if (args[1] === "resume") return stage.calls.push(["wake", args.at(-1)]), "";
  assert.deepEqual(args.slice(0, 2), ["workflow", "show"]);
  const row = stage.runs.find((r) => r.id === args[2]);
  assert.ok(row);
  const { id: runId, key, ...rest } = row;
  const status = cleanup.get(runId) ?? (cancelled.has(runId) || row.status === "cancelled" ? "completed" : null);
  if (cleanup.has(runId)) stage.calls.push(["cleanup", runId, status]);
  const run = { runId, status: "waiting", pauses: 1, updatedAt: "2025-01-01T00:59:59Z", ...rest };
  if (cancelled.has(runId)) Object.assign(run, { status: "cancelled", endedAt: "now" });
  return { run, steps: status ? [{ name: "onEnd", status }] : [] };
};
commands.gh = (args) => {
  const line = args.join(" ");
  if (line.startsWith("issue comment")) return stage.calls.push(["reply", args.at(-1)]), "https://reply";
  if (line.includes("subIssues(first:")) {
    const part = { url: "part", state: "OPEN", body: "<!-- t3 epic e1 api -->", viewerDidAuthor: true };
    return { data: { resource: { subIssues: { nodes: [part] } } } };
  }
  if (line.startsWith("issue close")) return stage.calls.push(["close", args[2]]), "";
  if (line.startsWith("api repos/")) return said;
  if (line.includes("trusted-users.toml"))
    return { data: { repository: { object: stage.trusted && { text: `github = ${JSON.stringify(stage.trusted)}`, isTruncated: false } } } };
  if (line.includes("addReaction")) {
    assert.ok(args.includes("id0=" + said.node_id));
    stage.calls.push(["seen"]);
    return { data: { r0: { subject: { id: said.node_id }, reaction: { content: "EYES" } } } };
  }
  if (line.startsWith("api graphql")) return { data: { resource: { ...stage.issue, url: URL } } };
  return failed(`unexpected: gh ${line}`);
};
const later = (body) => Effect.sync(body);
const { step } = T3;
Object.assign(T3, {
  webhook: (name, options) => ({ name, ...options }),
  subject: () => Effect.void,
  stop: (reason) => Effect.fail(new Error(`stopped: ${reason}`)),
  skip: (reason) => later(() => { throw new Error(`skipped: ${reason}`); }),
  runs: ({ workflow, keyPrefix = "", tag, before, limit = 500 }) => later(() => {
    const after = before === undefined ? 0 : stage.runs.findIndex((r) => r.id === before) + 1;
    if (before !== undefined) assert.ok(after, `invalid cursor ${before}`);
    return stage.runs.slice(after)
      .filter((r) => r.workflow === workflow && r.key.startsWith(keyPrefix) && (!tag || r.tags.includes(tag)))
      .slice(0, limit)
      .map(({ retired, version, ...summary }) => cancelled.has(summary.id) ? { ...summary, endedAt: "now", status: "cancelled" } : summary);
  }),
  cancel: (id) => later(() => { cancelled.add(id); stage.calls.push(["cancel", id]); }),
  start: fakeStart(({ name }, input) => (stage.calls.push(["start", name, input]), { runId: "abcdef0123456789" })),
});

export const { default: command } = await import("../../workflows/github-comment.mjs");
const { EpicInput } = await import("../../workflows/src/epic/schema.mjs");
const { remember } = await import("../../workflows/src/github/saved-input.mjs");
const { ProgramInput } = await import("../../workflows/src/program/keys.mjs");
const { loadSettings, settingsPath } = await import("../../workflows/src/settings/file.mjs");
export const root = repo("shop", { origin: true, files: { "t3.json": GATE, "engineering/platform.toml": mapOf("api") } });
export const apiRepo = repo("api", { origin: true, files: { "t3.json": GATE } });
for (const path of [root, apiRepo]) git(path, "branch", "stable");

export const URL = "https://github.com/o/shop/issues/1";
// The scene of a test, with nothing left of another. `identity`: the settings name a key, so inputs are sealed on the
// issue too. Without it only T3's store keeps them.
export const scene = (issue, runs = [], { identity = false } = {}) => {
  Object.assign(stage, { issue, runs, calls: [], trusted: ["owner"] });
  cancelled.clear();
  cleanup.clear();
  records.clear();
  T3.step = step;
  mkdirSync(dirname(settingsPath()), { recursive: true });
  writeFileSync(settingsPath(), `[commands]\n${identity ? 'identity = "~/.ssh/id_ed25519"\n' : ""}
[commands.repositories]\n"o/Shop" = ${JSON.stringify(join("~", "o", "shop"))}\n`);
};
export const asked = (body, { action = "created", repo = "o/shop" } = {}) => ({
  headers: { "x-github-event": "issue_comment" },
  body: JSON.stringify({ action, comment: { id: 7, body, user: { login: "owner" } }, repository: { full_name: repo } }),
});
export const link = ({ id, workflow, key, parent }) => records.set(`children/${workflow}/${key}`, { id, workflow, key, parent });
// What the workflow does on the comment `body`, with the engine's own steps; `truth` is what GitHub has in place of what
// the request says. The store keeps the inputs of earlier runs and nothing of an earlier command.
export const on = async (body, { truth = {}, result, planning = {}, ...request } = {}) => {
  stage.calls = [];
  cancelled.clear();
  for (const key of [...records.keys()]) if (!key.startsWith("inputs/")) records.delete(key);
  T3.step = step;
  for (const [id, answers] of Object.entries(planning)) records.set(`epic/${id}/answers`, answers);
  if (result) records.set("run-results/e1", result);
  stage.runs.filter((r) => r.parent).forEach(link);
  said = { id: 7, node_id: "N7", html_url: `${URL}#issuecomment-7`, body, user: { login: "owner" },
    created_at: "2025-01-01T01:00:00Z", updated_at: "2025-01-01T01:00:00Z", ...truth };
  await command.body(asked(body, request), { id: "run" }).run();
  return stage.calls;
};
export const made = (body, viewerDidAuthor = true) => ({ body, viewerDidAuthor });
export const at = (body, comments = []) => ({
  title: "A shop", author: { login: "owner" }, editor: null, lastEditedAt: null, timelineItems: { nodes: [] },
  ...body, comments: { pageInfo: { hasNextPage: false }, nodes: comments },
});
export const run = (workflow, id, more = {}) => ({ workflow, id, key: "k", tags: [], startedAt: "2025-01-01T00:00:10Z", endedAt: null, ...more });

// The input of the run `run` as the workflow keeps it, in T3's store and in the comment this returns.
export const save = async (workflow, id, input, run = id) => {
  const before = stage.calls;
  stage.calls = [];
  await remember({ workflow, id, run, issue: URL }, workflow === "epic" ? EpicInput : ProgramInput, { project: root, ...input }, await loadSettings()).run();
  const [body] = replies();
  stage.calls = before;
  assert.doesNotMatch(body, /private|token|thread|worktrees|autoMerge/);
  return made(body);
};
// A new T3, which knows the settings file and nothing of the runs before.
export const loseStore = () => records.clear();
