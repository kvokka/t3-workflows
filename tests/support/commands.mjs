// The commands on an issue (github-comment.mjs), whole, with GitHub and the engine played for tests/commands/. A test
// sets the scene: what GitHub shows of the issue (`stage.issue`), who the project trusts (`stage.trusted`) and the runs
// T3 knows (`stage.runs`). It sends a comment with `on(body)` and reads in `stage.calls` what the command did.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { numbered, unedited, writtenOn } from "./github.mjs";
import { keepSettings, signedBody, signedIssue, startedBy, vouch, vouchIssue } from "./records.mjs";
import { GATE, mapOf, sandbox } from "./repos.mjs";
import { commands, fakeStart, git, records, refused as failed } from "./runtime.mjs";

const { dir: home, repo, cleanup: removeFiles } = sandbox("commands"); // the worktrees of the epics go there
export { home, removeFiles };
export const stage = { issue: null, runs: [], calls: [], trusted: null };
const cancelled = new Set();
export const cleanup = new Map();
// The comment of the command as GitHub has it from now on.
export const edit = (fields) => Object.assign(said, fields);
export const replies = () => stage.calls.filter(([what]) => what === "reply").map(([, body]) => body);
// The address of the reply `i`, behind all comments that the scene has.
const addressOf = (i) => `${URL}#issuecomment-${(stage.issue?.comments.nodes.length ?? 0) + i + 1}`;
export const did = () => stage.calls.map(([what]) => what);
export const startedWith = () => stage.calls.find(([what]) => what === "start")?.[2];
let said, editing;
// The issue that the epic `e1` made for `api`.
const part = { url: "part", state: "OPEN", body: "<!-- t3 epic e1 api -->", viewerDidAuthor: true };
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
  if (line.startsWith("issue comment")) return stage.calls.push(["reply", args.at(-1)]), addressOf(replies().length - 1);
  if (line.includes("subIssues(first:")) return { data: { resource: { subIssues: { nodes: [part] } } } };
  if (line.startsWith("issue close")) return stage.calls.push(["close", args[2]]), "";
  if (line.startsWith("api repos/")) return said.deleted ? failed("gh: Not Found (HTTP 404)") : { id: said.databaseId, node_id: said.id };
  if (line.includes("node(id:")) return { data: { node: said } };
  if (line.includes("trusted-users.toml"))
    return { data: { repository: { object: stage.trusted && { text: `github = ${JSON.stringify(stage.trusted)}`, isTruncated: false } } } };
  if (line.includes("addReaction")) {
    assert.ok(args.includes("id0=" + said.id));
    stage.calls.push(["seen"]);
    if (editing) return Object.assign(said, editing), { data: { r0: { subject: { id: said.id, body: said.body }, reaction: { content: "EYES" } } } };
    return { data: { r0: { subject: { id: said.id, body: said.body }, reaction: { content: "EYES" } } } };
  }
  if (line.includes("REOPENED_EVENT")) return { data: { resource: { state: part.state, timelineItems: { filteredCount: 0 } } } };
  if (line.startsWith("api graphql")) return { data: { resource: { ...stage.issue, url: URL, ...(stage.issue && { comments: { ...stage.issue.comments, nodes: numbered(URL, stage.issue.comments.nodes) } }) } } };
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
const { markerLine } = await import("../../workflows/src/github/markers.mjs");
const { remember } = await import("../../workflows/src/github/saved-input.mjs");
const { ProgramInput } = await import("../../workflows/src/program/keys.mjs");
const { loadSettings, settingsPath } = await import("../../workflows/src/settings/file.mjs");
export const root = repo("shop", { origin: true, files: { "t3.json": GATE, "engineering/platform.toml": mapOf("api") } });
export const apiRepo = repo("api", { origin: true, files: { "t3.json": GATE } });
for (const path of [root, apiRepo]) git(path, "branch", "stable");

export const URL = "https://github.com/o/shop/issues/1";
// The scene of a test, with nothing left of another. The issue is a run's when its body ends in a marker of the workflow's
// account, or under the marker `madeAs` of `issue`, "" for none. `identity`: the settings name a key, so inputs are sealed on the
// issue too. Without it only T3's store keeps them. `homes`: by the id of a program, what T3 keeps of the issue it reports to.
// A program whose tag a run has reports to the issue of the scene unless `homes` says otherwise, null for nothing kept.
export const scene = (issue, runs = [], { identity = false, homes = {} } = {}) => {
  Object.assign(stage, { issue, runs, calls: [], trusted: ["owner"], lost: false, identity, homes });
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
// The run `parent` started this one and waits for it. `by` started it and does not wait.
export const link = ({ id, workflow, key, parent, by = parent }) => {
  if (parent) records.set(`children/${workflow}/${key}`, { id, workflow, key, parent });
  if (by) startedBy(by, { workflow, key });
};
// What the workflow does on the comment `body`, with the engine's own steps; `truth` is what GitHub has in place of what
// the request says. The store keeps the inputs of earlier runs and nothing of an earlier command.
// `step`: the engine's step in place of the usual one. `edited`: what the comment has once the command got its reaction.
// `after`: how the run of the command before this one ended, whose store this one finds. `seed`: more that the store has.
export const on = async (body, { truth = {}, result, planning = {}, step: played = step, edited, after, seed = {}, ...request } = {}) => {
  stage.calls = [];
  cancelled.clear();
  if (after) await command.onEnd({}, { id: "run", outcome: after }).run();
  else for (const key of [...records.keys()]) if (!key.startsWith("inputs/")) records.delete(key);
  T3.step = step;
  for (const [id, answers] of Object.entries(planning)) records.set(`epic/${id}/answers`, [{ at: "plan-1", said: answers }]);
  if (result) records.set("run-results/e1", result);
  for (const [key, value] of Object.entries(seed)) records.set(key, value);
  stage.runs.forEach(link);
  const tagged = stage.runs.flatMap(({ tags }) => tags).filter((tag) => tag.startsWith("program-")).map((tag) => [tag.slice("program-".length), { url: URL }]);
  for (const [id, home] of Object.entries({ ...Object.fromEntries(tagged), ...stage.homes })) if (home) records.set(`program/${id}/issue`, home);
  if (!stage.lost) {
    for (const c of numbered(URL, stage.issue?.comments.nodes ?? [])) if (c.viewerDidAuthor && !c.lastEditedAt && !c.forged) vouch(URL, c.body, c.url);
    const { madeAs, viewerDidAuthor, body } = stage.issue ?? {};
    const mark = madeAs ?? (viewerDidAuthor && markerLine(body));
    if (mark) vouchIssue(URL, mark);
    vouchIssue(part.url, part.body);
  }
  said = { ...writtenOn(URL, 7, body), ...truth };
  T3.step = played;
  editing = edited;
  await command.body(asked(body, request), { id: "run" }).run();
  return stage.calls;
};
export const made = (body, viewerDidAuthor = true) => ({ body, viewerDidAuthor });
export const at = (body, comments = []) => ({
  title: "A shop", ...unedited,
  ...body, comments: { pageInfo: { hasNextPage: false }, nodes: comments },
});
export const run = (workflow, id, more = {}) => ({ workflow, id, key: "k", tags: [], startedAt: "2025-01-01T00:00:10Z", endedAt: null, ...more });

// The input of the run `run` as the workflow keeps it, in T3's store and in the comment this returns.
export const save = async (workflow, id, input, run = id) => {
  const before = stage.calls;
  stage.calls = [];
  const settings = await loadSettings();
  keepSettings(run, settings.commands.identity);
  await remember({ workflow, id, run, issue: URL }, workflow === "epic" ? EpicInput : ProgramInput, { project: root, ...input }, settings).run();
  const [body] = replies();
  stage.calls = before;
  assert.doesNotMatch(body, /private|token|thread|worktrees|autoMerge/);
  return made(body);
};
// A comment of an earlier run behind `after` others, signed with the key the settings name in a scene with `identity`.
export const signedMade = async (body, after = stage.issue.comments.nodes.length) => made(await signedBody("~/.ssh/id_ed25519", URL, body, after));
// A new T3, which knows the settings file and nothing of the runs before. What those wrote carries their signature.
export const loseStore = async () => {
  if (stage.identity && stage.issue.viewerDidAuthor && markerLine(stage.issue.body)) stage.issue.body = await signedIssue("~/.ssh/id_ed25519", URL, stage.issue.body);
  for (const [i, c] of stage.issue.comments.nodes.entries())
    if (stage.identity && c.viewerDidAuthor && !c.body.startsWith("<!-- proof ")) Object.assign(c, await signedMade(c.body, i));
  records.clear();
  stage.lost = true;
};
