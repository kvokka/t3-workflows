// The commands of the owner on an issue (github-comment.mjs), whole, with GitHub and the engine played by the test:
// `node lib/commands.test.mjs`.
import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mock } from "node:test";
import { fakeStart, fakeAge, fakeStep, projectCommand, records } from "./test-runtime.mjs";

const home = (process.env.HOME = mkdtempSync(join(tmpdir(), "commands-"))); // the worktrees of the epics go there
process.on("exit", () => rmSync(home, { recursive: true, force: true }));
const { execFile, execFileSync } = childProcess;
let issue, said, runs, calls, sealedBytes;
const cancelled = new Set();
const cleanup = new Map();
const replies = () => calls.filter(([what]) => what === "reply").map(([, body]) => body);
mock.method(childProcess, "execFile", (file, args, options, done) => {
  if (file === "age" && sealedBytes !== undefined)
    return { stdin: { on() {}, end() { done(sealedBytes ? null : new Error("no key"), Buffer.alloc(sealedBytes)); } } };
  if (file === "age" || file === "ssh-keygen") return fakeAge(file, args, done);
  if (projectCommand(file, args)) return execFile(file, args, options, done);
  const line = args.join(" ");
  if (line.startsWith("workflow show ")) {
    const row = runs.find((r) => r.id === args[2]);
    assert.ok(row);
    const { id: runId, key, ...rest } = row;
    const status = cleanup.get(runId) ?? (cancelled.has(runId) || row.status === "cancelled" ? "completed" : null);
    if (cleanup.has(runId)) calls.push(["cleanup", runId, status]);
    const run = { runId, status: "waiting", pauses: 1, updatedAt: "2025-01-01T00:59:59Z", ...rest };
    if (cancelled.has(runId)) Object.assign(run, { status: "cancelled", endedAt: "now" });
    return done(null, JSON.stringify({ run, steps: status ? [{ name: "onEnd", status }] : [] }), "");
  }
  if (line.startsWith("workflow resume")) return calls.push(["wake", args.at(-1)]), done(null, "", "");
  assert.equal(file, "gh");
  if (line.includes("subIssues(first:")) {
    const part = { url: "part", state: "OPEN", body: "<!-- t3 epic e1 api -->", viewerDidAuthor: true };
    return done(null, JSON.stringify({ data: { resource: { subIssues: { nodes: [part] } } } }), "");
  }
  if (line.startsWith("issue close")) return calls.push(["close", args[2]]), done(null, "", "");
  if (line.startsWith("api repos/")) return done(null, JSON.stringify(said), "");
  if (line.includes("addReaction")) {
    assert.ok(args.includes("id0=" + said.node_id));
    calls.push(["seen"]);
    return done(null, JSON.stringify({ data: { r0: { subject: { id: said.node_id }, reaction: { content: "EYES" } } } }), "");
  }
  if (line.startsWith("api graphql")) return done(null, JSON.stringify({ data: { resource: { ...issue, url: URL } } }), "");
  if (line.startsWith("issue comment")) return calls.push(["reply", args.at(-1)]), done(null, "https://reply", "");
  return done({ code: 1 }, "", `unexpected: gh ${line}`);
});
syncBuiltinESMExports();
const later = (body) => Effect.sync(body);
Object.assign(T3, {
  webhook: (name, options) => ({ name, ...options }),
  subject: () => Effect.void,
  stop: (reason) => Effect.fail(new Error(`stopped: ${reason}`)),
  skip: (reason) => later(() => { throw new Error(`skipped: ${reason}`); }),
  runs: ({ workflow, keyPrefix = "", tag, before, limit = 500 }) => later(() => {
    const after = before === undefined ? 0 : runs.findIndex((r) => r.id === before) + 1;
    if (before !== undefined) assert.ok(after, `invalid cursor ${before}`);
    return runs.slice(after)
      .filter((r) => r.workflow === workflow && r.key.startsWith(keyPrefix) && (!tag || r.tags.includes(tag)))
      .slice(0, limit)
      .map(({ retired, version, ...summary }) => cancelled.has(summary.id) ? { ...summary, endedAt: "now", status: "cancelled" } : summary);
  }),
  cancel: (id) => later(() => { cancelled.add(id); calls.push(["cancel", id]); }),
  start: fakeStart(({ name }, input) => (calls.push(["start", name, input]), { runId: "abcdef0123456789" })),
});

const { default: command } = await import("../github-comment.mjs");
const { OWNERS, ROOTS } = await import("./connected.mjs");
OWNERS.splice(0, OWNERS.length, "owner");
const root = join(home, "o", "shop");
ROOTS.clear();
ROOTS.set("o/shop", root);
const { remember } = await import("./resume-input.mjs");
const { successorKey } = await import("./program-stop.mjs");
const { default: program } = await import("../program.mjs");

const URL = "https://github.com/o/shop/issues/1";
const asked = (body, { login = "owner", action = "created", repo = "o/shop" } = {}) => ({
  headers: { "x-github-event": "issue_comment" },
  body: JSON.stringify({ action, comment: { id: 7, body, user: { login } }, repository: { full_name: repo } }),
});
const link = ({ id, workflow, key, parent }) => records.set(`children/${workflow}/${key}`, { id, workflow, key, parent });
// What the workflow does on the comment `body`; `truth` is what GitHub has in place of what the request says.
const on = async (body, { truth = {}, result, planning = {}, ...request } = {}) => {
  calls = [];
  cancelled.clear();
  records.clear();
  for (const [id, answers] of Object.entries(planning)) records.set(`epic/${id}/answers`, answers);
  if (result) records.set("run-results/e1", result);
  runs.filter((r) => r.parent).forEach(link);
  said = { id: 7, node_id: "N7", html_url: `${URL}#issuecomment-7`, body, user: { login: request.login ?? "owner" },
    created_at: "2025-01-01T01:00:00Z", updated_at: "2025-01-01T01:00:00Z", ...truth };
  await command.body(asked(body, request), { id: "run" }).run();
  return calls;
};
const made = (body, viewerDidAuthor = true) => ({ body, viewerDidAuthor });
const at = (body, comments = []) => ({ title: "A shop", ...body, comments: { pageInfo: { hasNextPage: false }, nodes: comments } });
const run = (workflow, id, more = {}) => ({ workflow, id, key: "k", tags: [], startedAt: "2025-01-01T00:00:10Z", endedAt: null, ...more });

const save = async (workflow, id, input, run = id) => {
  calls = [];
  await remember(workflow, id, run, URL, { root, ...input }).run();
  const [body] = replies();
  assert.doesNotMatch(body, /private|token|thread|worktrees|autoMerge/);
  return made(body);
};

// Nothing starts for anyone else, on an edit, in another repository, on a pull request, or on a request made up.
issue = at(made("Sell things.", false));
runs = [];
await assert.rejects(on("/t3 program", { login: "stranger" }), /skipped/);
await assert.rejects(on("/t3 program", { action: "edited" }), /skipped/);
await assert.rejects(on("/t3 program", { repo: "o/r" }), /skipped/);
await assert.rejects(on("please stop"), /skipped/);
await assert.rejects(on("/t3 stop!", { truth: { user: { login: "stranger" } } }), /skipped/);
await assert.rejects(on("/t3 program", { truth: { html_url: "https://github.com/o/shop/pull/3#issuecomment-7" } }), /skipped/);
assert.deepEqual(calls, []);

// UTF-8 bytes, JSON escaping and age overhead each matter. A size refusal carries no input.
const huge = "я".repeat(24_000);
issue = at(made(huge, false));
for (const [name, advice] of [["program", /PRD.md/], ["epic", /shorter `task`.*link/]]) {
  await on(`/t3 ${name}`);
  assert.deepEqual(calls.map(([what]) => what), ["seen", "reply"]);
  assert.match(replies()[0], advice);
  assert.doesNotMatch(replies()[0], /я/);
}
const seal = (task) => remember("epic", "e1", "e1", URL, { root, task }).run();
calls = [];
sealedBytes = 0;
await assert.rejects(seal(huge), /stopped: .*shorter/);
await assert.rejects(seal('"'.repeat(24_000)), /stopped: .*shorter/);
await assert.rejects(seal("private"), /age failed.*FNOX/);
sealedBytes = 45_000;
await assert.rejects(seal("private"), /stopped: .*shorter/);
assert.equal(replies().length, 3);
assert.doesNotMatch(replies().join(""), /private|я|<!-- input /);
sealedBytes = 44_900;
await seal("private");
assert.match(replies().at(-1), /<!-- input .* -->\n\n<!-- t3 epic e1 input e1 -->$/);
sealedBytes = undefined;
issue = at(made("Sell things.", false));

// An issue of the owner is the goal of a new program; the reply carries the marker a later command finds it by.
const [, [, name, input], [, reply]] = await on("/t3 program");
assert.equal(name, "program");
assert.deepEqual({ ...input, root: "" }, { root: "", issue: URL, goal: "A shop\n\nSell things." });
assert.match(reply, /<!-- t3 program abcdef01 started abcdef0123456789 -->/);
assert.equal((await on("/t3 epic"))[1][2].goal, undefined);
// A marker someone else wrote says nothing.
issue = at(made("Sell things.", false), [made("<!-- t3 program 99999999 m1 plan -->", false)]);
assert.equal((await on("/t3 program"))[1][2].program, undefined);

const git = (cwd, ...args) => execFileSync("git", ["-c", "core.hooksPath=/dev/null", "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
Object.assign(process.env, { GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" });
for (const path of [root, join(home, "o", "api")]) {
  mkdirSync(path, { recursive: true });
  git(path, "init", "-qb", "main");
  writeFileSync(join(path, "t3.json"), '{"scripts":[{"name":"ci","command":"true"}]}');
  writeFileSync(join(path, "epic.json"), '{"repos":{"api":{"path":"../api"},"root":{"path":"."}}}');
  git(path, "add", "-A");
  git(path, "commit", "-qm", "start");
  git(path, "branch", "stable");
}

// Stop after the program has read the supplied issue. A chained milestone must not
// replace the initial budget with its remaining allowance.
issue = at(made("Different public goal.\n\n<!-- t3 program a1b2c3d4 -->"));
const model = { instanceId: "test", model: "chosen", options: [{ id: "effort", value: "high" }] };
const owner = { goal: "private/PRD.md", base: "stable", autoMerge: false, milestones: 8,
  epic: { approvePlan: true, ciCycles: 6, reviews: 4, planReviewers: [], seamReviewer: null, scout: model }, qa: model };
const previousStep = T3.step;
T3.step = fakeStep((name, _, body) => name === "prompts" ? Effect.fail(new Error("cut")) : body);
const start = async (more) => {
  calls = [];
  await assert.rejects(program.body({ root, issue: URL, ...owner, thread: "gone", token: "private",
    epic: { ...owner.epic, worktrees: { api: "gone" }, watcher: "gone" }, ...more }, { id: "a1b2c3d4ee" }).run(), /cut/);
  return replies();
};
const [body] = await start({});
assert.doesNotMatch(body, /private|token|thread|worktrees|autoMerge/);
const saved = made(body);
assert.deepEqual(await start({ program: "a1b2c3d4", milestone: 7, milestones: 2, report: "old", before: {} }), []);
T3.step = previousStep;
issue.comments.nodes = [made(saved.body, false)];
await on("/t3 resume");
assert.match(replies()[0], /No verified settings/);
issue.comments.nodes.push({ ...saved, lastEditedAt: "now" });
await on("/t3 resume");
assert.match(replies()[0], /No verified settings/);
issue.comments.nodes.push(made(saved.body.replace(/<!-- input [^ ]+ -->/, "<!-- input YmFk -->")));
await on("/t3 resume");
assert.match(replies()[0], /Cannot restore settings/);
issue.comments.nodes.push(saved, made("<!-- t3 program a1b2c3d4 m7 report -->"),
  made("<!-- input fake -->\n\n<!-- t3 program a1b2c3d4 input dead -->", false));
for (const go of ["/t3 resume", "/t3 Continue"])
  assert.deepEqual({ ...(await on(go)).find(([what]) => what === "start")[2], root: "" }, { root: "", issue: URL, ...owner, program: "a1b2c3d4" });
assert.match(replies()[0], /program `a1b2c3d4` goes on/);
await on(`/t3 resume ${JSON.stringify({ goal: huge })}`);
assert.deepEqual(calls.map(([what]) => what), ["seen", "reply"]);
assert.match(replies()[0], /PRD.md/);
const patch = '/t3 resume {"autoMerge":true,"epic":{"reviews":2}}';
assert.deepEqual((await on(patch))[1][2], { root, issue: URL, program: "a1b2c3d4", ...owner, autoMerge: true, epic: { ...owner.epic, reviews: 2 } });
for (const edits of [
  { milestone: 2 }, { root: "elsewhere" }, { epic: { watcher: "stale" } },
  { milestones: 0 }, { epic: { reviews: 0 } }, { epic: { ciCycles: 0.5 } },
]) {
  await on(`/t3 resume ${JSON.stringify(edits)}`);
  assert.ok(!calls.some(([what]) => what === "start"));
  assert.match(replies()[0], /Cannot restore settings/);
}
await assert.rejects(on(patch, { truth: { created_at: "then", updated_at: "now" } }), /skipped/);
for (const start of ["/t3 epic", "/t3 program"]) {
  await on(start);
  assert.match(replies()[0], /belongs to the program `a1b2c3d4`/);
}
await on("/t3 stop");
assert.match(replies()[0], /Nothing runs/);

// The first run can still be untagged when the next command arrives.
runs = [run("program", "a1b2c3d4ee")];
assert.deepEqual(await on("/t3 stop!"), [["seen"], ["cancel", "a1b2c3d4ee"]]);

runs = [
  run("program", "old", { tags: ["program-a1b2c3d4"], endedAt: "then" }),
  run("program", "new", { key: successorKey("a1b2c3d4", 2, "old"), status: "paused" }),
  run("program", "other", { key: "a1b2c3d4/m2-other" }),
];
await on("/t3 stop");
assert.deepEqual(records.get("program-stops/old"), { url: URL + "#issuecomment-7", hard: false });
assert.deepEqual(await on("/t3 stop!"), [["seen"], ["cancel", "new"]]);
assert.deepEqual((await on("/t3 resume"))[1], ["wake", "new"]);

// An explicit restart has an unrelated key. Even newer program comments and
// a program marker in the issue body must leave its full start id discoverable.
issue.comments.nodes.push(made("<!-- t3 program a1b2c3d4 started feed123456789 -->"), made("<!-- t3 program a1b2c3d4 m4 plan -->"));
runs = [runs[0], run("program", "feed123456789", { key: "github/N8" })];
assert.deepEqual(await on("/t3 stop!"), [["seen"], ["cancel", "feed123456789"]]);
issue.comments.nodes.splice(-2);

// A stop waits for the milestone; a shouted one does not. Both find the run by the program's tag, ended runs left out.
runs = [run("program", "r2", { tags: ["program-a1b2c3d4"] }), run("program", "r1", { tags: ["program-a1b2c3d4"], endedAt: "then" }), run("program", "other")];
for (const soft of ["/t3 stop", "/t3 Stop\n"]) {
  assert.deepEqual((await on(soft)).map(([what]) => what), ["seen", "reply"]);
  assert.deepEqual([...records], [[`github-commands/${encodeURIComponent(URL)}`, 7],
    ["program-stops/r2", { url: `${URL}#issuecomment-7`, hard: false }]]);
}
for (const hard of ["/t3 stop!", "/t3 STOP", "/t3 STOP!!!!!!!!"]) {
  assert.deepEqual(await on(hard), [["seen"], ["cancel", "r2"]]);
  assert.deepEqual(records.get("program-stops/r2"), { url: `${URL}#issuecomment-7`, hard: true });
}
// A resume wakes what a failed step holds, however deep, and nothing of another program; with nothing failed it only
// takes a stop back. A run without its version is left to the program's new run.
const deep = [
  run("epic", "e1", { key: "a1b2c3d4/m4", parent: "r2" }),
  run("review-loop", "l1", { key: "e1/build/api", parent: "e1", status: "paused" }),
  run("review-loop", "l2", { key: "e2/build/api", parent: "e2", status: "paused" }),
  run("epic", "e2", { key: "a1b2c3d4/m4.2", parent: "another" }),
];
const [top] = runs;
runs.push(...deep);
await on(patch);
assert.match(replies()[0], /only for a new run/);
assert.deepEqual((await on("/t3 resume")).slice(0, 2), [["seen"], ["wake", "l1"]]);
deep[1].status = "waiting";
const deleted = records.delete.bind(records);
const unstopped = [];
records.delete = (key) => (unstopped.push(key), deleted(key));
await on("/t3 resume");
records.delete = deleted;
assert.deepEqual(unstopped, ["program-stops/r2"]);
assert.match(replies()[0], /under way and no step of it failed: it goes on/);
top.retired = true;
assert.deepEqual((await on("/t3 resume"))[1][2], { root, issue: URL, program: "a1b2c3d4", ...owner });
// A new explicit start replaces the saved input. Omitted models stay omitted.
const changed = { goal: "changed", autoMerge: true, epic: { approvePlan: false } };
const attempt = await save("program", "a1b2c3d4", changed, "bb");
issue.comments.nodes.push(attempt);
assert.deepEqual((await on("/t3 resume"))[1][2], { root, issue: URL, program: "a1b2c3d4", ...changed });
// A stopped replacement must never inherit permission to merge from its predecessor.
const original = [...issue.comments.nodes];
const prior = runs;
runs = [run("program", "cc", { tags: top.tags }), run("program", "bb", { tags: top.tags })];
const refused = async () => {
  calls = [];
  await assert.rejects(program.body({ root, issue: URL, program: "a1b2c3d4", ...changed, autoMerge: false }, { id: "cc" }).run(),
    /still under way/);
};
await refused();
assert.match(replies()[0], /program a1b2c3d4 started cc/);
assert.match(replies()[1], /program a1b2c3d4 refused cc/);
issue.comments.nodes.push(...replies().map((body) => ({ ...made(body), url: URL })));
await refused();
assert.deepEqual(replies(), []);
runs = prior;
const latest = await save("program", "a1b2c3d4", { ...changed, autoMerge: false }, "cc");
const refusal = async (message) => {
  await on("/t3 resume");
  assert.match(replies()[0], message);
  assert.deepEqual(calls.map(([what]) => what), ["seen", "reply"]);
};
await refusal(/No verified settings/);
issue.comments.nodes.push(latest, made("<!-- t3 program a1b2c3d4 started bb -->"), attempt);
assert.equal((await on("/t3 resume"))[1][2].autoMerge, false);
issue.comments.nodes = issue.comments.nodes.filter((c) => c !== latest);
await refusal(/No verified settings/);
issue.comments.nodes.push(made(attempt.body.replace("input bb -->", "input cc -->")));
await refusal(/Cannot restore settings/);
issue.comments.nodes = original;
top.retired = false;
// Every filtered page is full before the live program, its build and its paused loop.
const ended = (workflow, fields) => Array.from({ length: 500 }, (_, n) =>
  run(workflow, `${workflow}-${n}`, { endedAt: "then", ...fields(n) }));
const recent = [
  ...ended("program", () => ({ tags: top.tags })),
  ...ended("epic", (n) => ({ key: `a1b2c3d4/m4.${n + 5}` })),
  ...ended("review-loop", (n) => ({ key: `e1/build/api-${n}` })),
];
runs = [...recent, ...runs];
deep[1].status = "paused";
assert.deepEqual((await on("/t3 resume")).slice(0, 2), [["seen"], ["wake", "l1"]]);
assert.deepEqual(await on("/t3 stop!"), [["seen"], ["cancel", "r2"], ["cancel", "e1"], ["cancel", "l1"]]);
cancelled.clear();
const { endStuck } = await import("./program-resume.mjs");
await assert.rejects(endStuck("a1b2c3d4", "new").run(), /still under way/);
Object.assign(deep[0], { version: 7, retired: true });
calls = [];
assert.match((await endStuck("a1b2c3d4", "new").run())[0], /epic@7/);
assert.deepEqual(calls, [["cancel", "e1"], ["cancel", "l1"], ["cancel", "r2"]]);
// Cancellation status alone cannot authorize a restart. A failed cleanup stays visible.
// The next attempt must still find a dependent loop after its parent was marked cancelled.
const stand = run("review-loop", "stand", { key: "r2/stand-fix-4-1", status: "cancelled", endedAt: "then" });
const writer = run("review-loop", "writer", { key: "r2/e2e-write-4" });
runs = [run("program", "r2", { tags: top.tags, status: "cancelled", endedAt: "then" }), stand, writer];
for (const child of [stand, writer]) link({ ...child, parent: "r2" });
cleanup.set("stand", "failed");
calls = [];
await assert.rejects(endStuck("a1b2c3d4", "new").run(), /Cleanup failed.*stand/);
assert.deepEqual(calls, [["cancel", "writer"], ["cleanup", "stand", "failed"]]);
cleanup.set("stand", "completed");
calls = [];
await endStuck("a1b2c3d4", "new").run();
assert.deepEqual(calls, [["cleanup", "stand", "completed"]]);
cleanup.clear();
cancelled.clear();
runs = [top];
// So a stop does from the issue of a milestone, and from one the milestone's epic made.
issue = at(made("Milestone 4\n\n<!-- t3 program a1b2c3d4 m4 -->"), [made("<!-- t3 epic e1 plan -->")]);
assert.deepEqual(await on("/t3 stop!"), [["seen"], ["cancel", "r2"]]);
runs[0].endedAt = "then";
await on("/t3 resume");
assert.match(replies()[0], /on its own issue/);
runs[0].endedAt = null;
// So a stop does from the issue of a milestone, and from one the milestone's epic made, with the epic it waits for.
issue = at(made("<!-- t3 epic e1 api -->"));
runs.push(...recent.filter((r) => r.workflow === "epic"), run("epic", "e1", { key: "a1b2c3d4/m4", parent: "r2" }));
assert.deepEqual(await on("/t3 stop!"), [["seen"], ["cancel", "r2"], ["cancel", "e1"]]);

// An epic of its own: the newest of the issue, which no second one joins and which starts nothing after it.
issue = at(made("Feature", false), [made("<!-- t3 epic e0 started e0 -->"), made("<!-- t3 epic e1 started e1 -->"), made("<!-- t3 epic e1 plan -->"), made("thanks", false)]);
runs = [run("epic", "e1"), run("epic", "e0", { endedAt: "then" })];
for (const start of ["/t3 epic", "/t3 program"]) {
  await on(start);
  assert.match(replies()[0], /epic `e1` is still under way/);
}
await on("/t3 stop");
assert.match(replies()[0], /goes on to its end/);
assert.deepEqual(await on("/t3 stop!"), [["seen"], ["cancel", "e1"]]);

await on("/t3 resume");
assert.match(replies()[0], /under way and no step of it failed\. /);

// An ended epic: a new one gets the issue and the work of every epic before it, in each repository, what was not
// committed too; the issues of the last are closed.
const { worktreeOf } = await import("./epic-repos.mjs");
const apiRepo = join(home, "o", "api");
const { path: api } = await worktreeOf(apiRepo, "epic/e1", git(apiRepo, "rev-parse", "HEAD"), undefined, { id: "e1" }).run();
git(api, "commit", "-qm", "half", "--allow-empty");
writeFileSync(join(api, "open"), "not committed");
git(root, "switch", "-qc", "epic/e0");
git(root, "commit", "-qm", "docs", "--allow-empty");
git(root, "switch", "-q", "main");
runs[0].endedAt = "then";
const chosen = { push: false, task: "private task", base: "stable", architect: model, planReviewers: [model],
  approvePlan: true, reviews: 1, ciCycles: 5, seamReviewer: null };
issue.comments.nodes.push(await save("epic", "e1", { ...chosen, watcher: "gone", thread: "gone",
  waited: {}, worktrees: { api }, begun: { common: "old state", repos: {} }, token: "private" }));
await on('/t3 resume {"ciCycles":0}');
assert.match(replies()[0], /Cannot restore settings/);
assert.ok(!calls.some(([what]) => what === "start"));
assert.match(git(api, "status", "--porcelain"), /open/);
const leftover = run("review-loop", "leftover", { key: "e1/build/api", parent: "e1", endedAt: "then", status: "cancelled" });
runs.push(leftover);
cleanup.set("leftover", "failed");
await assert.rejects(on("/t3 resume"), /Cleanup failed.*leftover/);
assert.match(git(api, "status", "--porcelain"), /open/);
assert.ok(!calls.some(([what]) => what === "start"));
cleanup.clear();
// A caller-supplied path and a checkout someone placed at the usual path both lack proof of creation.
const custom = join(home, "o", "shop work");
const usual = join(home, ".t3/worktrees/shop/epic-e0");
mkdirSync(join(home, ".t3/worktrees/shop"));
git(root, "worktree", "add", custom, "epic/e0");
for (const path of [custom, usual]) {
  if (path !== custom) git(root, "worktree", "move", custom, path);
  writeFileSync(join(path, "owner-edit"), "pending");
  await assert.rejects(on("/t3 resume"), (e) => e.message.includes(path) && /epic\/e0.*\n\?\? owner-edit/.test(e.message));
  assert.equal(git(path, "status", "--porcelain"), "?? owner-edit");
  assert.equal(git(path, "stash", "list"), "");
  assert.ok(!calls.some(([what]) => what === "start" || what === "reply"));
}
rmSync(join(usual, "owner-edit"));
const went = await on("/t3 resume");
const [, [, again, { begun, ...rest }]] = went;
assert.equal(again, "epic");
assert.deepEqual(rest, { root, issue: URL, ...chosen });
assert.match(begun.common, /^## The work already begun.*step `begun`.*t3 workflow show run --json/s);
assert.match(begun.repos.api, /`epic\/e1`: 1 commits.*what was not committed on `epic\/e1`/s);
assert.match(begun.repos.root, /`epic\/e0`: 1 commits/);
assert.equal(git(api, "status", "--porcelain"), "");
assert.match(replies()[0], /goes on with the work of the epic `e1`[^]*<!-- t3 epic abcdef0123456789 started/);
assert.deepEqual(went.at(-1), ["close", "part"]);
const planning = { e1: "Private correction", e0: "Private answer" };
const resumed = await on("/t3 resume", { planning });
assert.deepEqual(resumed[1][2].begun, { ...begun, planAnswers: "Private answer\nPrivate correction" });
assert.doesNotMatch(replies().join("\n"), /Private/);
// So it does in a new T3, which knows none of the runs.
runs = [];
assert.deepEqual((await on("/t3 resume"))[1][2].begun, begun);
runs = [run("epic", "e1"), run("epic", "e0", { endedAt: "then" })];
// One T3 has no version of is ended first.
Object.assign(runs[0], { endedAt: null, retired: true });
const retired = await on("/t3 resume");
assert.deepEqual(retired.slice(1, 3).map(([what, id]) => [what, id]), [["cancel", "e1"], ["start", "epic"]]);
assert.deepEqual(retired[2][2], { ...rest, begun });
// One that passed has nothing left.
const success = { disposition: "passed", branch: "epic/e1", repos: [], summary: "", outcome: "done" };
runs = [run("epic", "e1", { endedAt: "then", status: "completed" })];
const conflict = async (result) => {
  await on("/t3 resume", { result });
  assert.match(replies()[0], /Conflicting final records/);
  assert.deepEqual(calls.map(([op]) => op), ["seen", "reply"]);
};
await conflict(success);
issue.comments.nodes.push(made("Finished\n\n<!-- t3 epic e1 end passed -->"));
await on("/t3 resume", { result: success });
assert.match(replies()[0], /passed: nothing/);
await conflict({ ...success, disposition: "failed" });
runs[0].status = "cancelled";
await conflict(success);
runs = [];
await on("/t3 resume");
assert.match(replies()[0], /passed: nothing/);
assert.deepEqual(calls.map(([op]) => op), ["seen", "reply"]);
issue.comments.nodes.push(made("<!-- t3 epic e1 end cancelled -->"));
await conflict();
// The issue of one repository of an epic is not the epic's; nothing is nobody's.
issue = at(made("<!-- t3 epic e1 api -->"));
await on("/t3 resume");
assert.match(replies()[0], /belongs to the epic `e1`/);
for (const start of ["/t3 epic", "/t3 program"]) {
  await on(start);
  assert.match(replies()[0], /belongs to the epic `e1`/);
  assert.ok(!calls.some(([what]) => what === "start"));
}
const { default: loop } = await import("../review-loop.mjs");
issue = at(made("Task", false));
calls = [];
T3.step = fakeStep((name, _, body) => name === "prompts" ? Effect.fail(new Error("cut")) : body);
await assert.rejects(loop.body({ project: root, issue: URL }, { id: "deed" }).run(), /cut/);
T3.step = previousStep;
issue.comments.nodes.push(made(replies()[0]), made("<!-- t3 ask deed owner-coder-1 -->"));
runs = [run("review-loop", "deed", { status: "paused" })];
assert.deepEqual((await on("/t3 resume"))[1], ["wake", "deed"]);
assert.deepEqual(await on("/t3 stop!"), [["seen"], ["cancel", "deed"]]);
await on("/t3 stop");
assert.match(replies()[0], /review-loop.*deed/);
issue = at(made("New", false));
await on("/t3 resume");
assert.match(replies()[0], /Nothing was started/);

// What is no command gets the list of them.
for (const odd of ["/t3", "/t3 program now", "/t3 program!", "/t3 resume!", "/t3 start"]) {
  await on(odd);
  assert.match(replies()[0], /The commands/);
  assert.equal(calls.length, 2);
}

// One run per comment; a request that is none of a new comment is told apart by GitHub's own delivery id.
const { key } = command.triggers[0];
assert.equal(key(asked("x")), "comment-7");
assert.equal(key(asked("x", { action: "deleted" })), undefined);
assert.equal(key({ body: '{"zen":"ping"}' }), undefined);
console.log("ok");
