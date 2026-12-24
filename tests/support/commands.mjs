// The commands of the owner on an issue (github-comment.mjs), whole, with GitHub and the engine played for
// lib/commands*.test.mjs. A test sets what GitHub shows of the issue (`stage.issue`) and the runs T3 knows
// (`stage.runs`), sends a comment with `on(body)`, and reads in `stage.calls` what the command did.
import assert from "node:assert/strict";
import { commands, fakeStart, git, records, refused as failed } from "./runtime.mjs";
import { GATE, sandbox } from "./repos.mjs";

const { dir: home, repo, cleanup: removeFiles } = sandbox("commands"); // the worktrees of the epics go there
export { home, removeFiles };
export const stage = { issue: null, runs: [], calls: [] };
let said;
export const cancelled = new Set();
export const cleanup = new Map();
export const replies = () => stage.calls.filter(([what]) => what === "reply").map(([, body]) => body);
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
  if (line.includes("subIssues(first:")) {
    const part = { url: "part", state: "OPEN", body: "<!-- t3 epic e1 api -->", viewerDidAuthor: true };
    return { data: { resource: { subIssues: { nodes: [part] } } } };
  }
  if (line.startsWith("issue close")) return stage.calls.push(["close", args[2]]), "";
  if (line.startsWith("api repos/")) return said;
  if (line.includes("addReaction")) {
    assert.ok(args.includes("id0=" + said.node_id));
    stage.calls.push(["seen"]);
    return { data: { r0: { subject: { id: said.node_id }, reaction: { content: "EYES" } } } };
  }
  if (line.startsWith("api graphql")) return { data: { resource: { ...stage.issue, url: URL } } };
  if (line.startsWith("issue comment")) return stage.calls.push(["reply", args.at(-1)]), "https://reply";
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
const { OWNERS, ROOTS } = await import("../../workflows/src/settings/connected.mjs");
OWNERS.splice(0, OWNERS.length, "owner");
const files = { "t3.json": GATE, "epic.json": '{"repos":{"api":{"path":"../api"},"root":{"path":"."}}}' };
export const root = repo("shop", { files });
export const apiRepo = repo("api", { files });
for (const path of [root, apiRepo]) git(path, "branch", "stable");
ROOTS.clear();
ROOTS.set("o/shop", root);
export const { remember } = await import("../../workflows/src/github/saved-input.mjs");

export const URL = "https://github.com/o/shop/issues/1";
export const asked = (body, { login = "owner", action = "created", repo = "o/shop" } = {}) => ({
  headers: { "x-github-event": "issue_comment" },
  body: JSON.stringify({ action, comment: { id: 7, body, user: { login } }, repository: { full_name: repo } }),
});
export const link = ({ id, workflow, key, parent }) => records.set(`children/${workflow}/${key}`, { id, workflow, key, parent });
// What the workflow does on the comment `body`, with the engine's own steps; `truth` is what GitHub has in place of
// what the request says.
export const on = async (body, { truth = {}, result, planning = {}, ...request } = {}) => {
  stage.calls = [];
  cancelled.clear();
  records.clear();
  T3.step = step;
  for (const [id, answers] of Object.entries(planning)) records.set(`epic/${id}/answers`, answers);
  if (result) records.set("run-results/e1", result);
  stage.runs.filter((r) => r.parent).forEach(link);
  said = { id: 7, node_id: "N7", html_url: `${URL}#issuecomment-7`, body, user: { login: request.login ?? "owner" },
    created_at: "2025-01-01T01:00:00Z", updated_at: "2025-01-01T01:00:00Z", ...truth };
  await command.body(asked(body, request), { id: "run" }).run();
  return stage.calls;
};
export const made = (body, viewerDidAuthor = true) => ({ body, viewerDidAuthor });
export const at = (body, comments = []) => ({ title: "A shop", ...body, comments: { pageInfo: { hasNextPage: false }, nodes: comments } });
export const run = (workflow, id, more = {}) => ({ workflow, id, key: "k", tags: [], startedAt: "2025-01-01T00:00:10Z", endedAt: null, ...more });

export const save = async (workflow, id, input, run = id) => {
  stage.calls = [];
  await remember(workflow, id, run, URL, { root, ...input }).run();
  const [body] = replies();
  assert.doesNotMatch(body, /private|token|thread|worktrees|autoMerge/);
  return made(body);
};
export const model = { instanceId: "test", model: "chosen", options: [{ id: "effort", value: "high" }] };
