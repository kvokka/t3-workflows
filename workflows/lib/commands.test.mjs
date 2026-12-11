// The commands of the owner on an issue (github-comment.mjs), whole, with GitHub and the engine played by the test:
// `node lib/commands.test.mjs`.
import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { mock } from "node:test";
import { records } from "./test-runtime.mjs";

let issue, said, runs, calls;
const replies = () => calls.filter(([what]) => what === "reply").map(([, body]) => body);
mock.method(childProcess, "execFile", (file, args, _, done) => {
  assert.equal(file, "gh");
  const line = args.join(" ");
  if (line.startsWith("api repos/")) return done(null, JSON.stringify(said), "");
  if (line.includes("addReaction")) return calls.push(["seen"]), done(null, "{}", "");
  if (line.startsWith("api graphql")) return done(null, JSON.stringify({ data: { resource: issue } }), "");
  if (line.startsWith("issue view")) return done(null, '{"comments":[]}', "");
  if (line.startsWith("issue comment")) return calls.push(["reply", args.at(-1)]), done(null, "https://reply", "");
  return done({ code: 1 }, "", `unexpected: gh ${line}`);
});
syncBuiltinESMExports();
const later = (body) => Effect.sync(body);
Object.assign(T3, {
  webhook: (name, options) => ({ name, ...options }),
  subject: () => Effect.void,
  skip: (reason) => later(() => { throw new Error(`skipped: ${reason}`); }),
  runs: ({ workflow }) => later(() => runs.filter((r) => r.workflow === workflow)),
  cancel: (id) => later(() => void calls.push(["cancel", id])),
  start: ({ name }, input) => later(() => (calls.push(["start", name, input]), { runId: "abcdef0123456789" })),
});

const { default: command } = await import("../github-comment.mjs");
const { programBody } = await import("./program-issue.mjs");

const URL = "https://github.com/umum-ai/sandcastle/issues/28";
const asked = (body, { login = "kvokka", action = "created", repo = "umum-ai/sandcastle" } = {}) => ({
  headers: { "x-github-event": "issue_comment" },
  body: JSON.stringify({ action, comment: { id: 7, body, user: { login } }, repository: { full_name: repo } }),
});
// What the workflow does on the comment `body`; `truth` is what GitHub has in place of what the request says.
const on = async (body, { truth = {}, ...request } = {}) => {
  calls = [];
  records.clear();
  said = { node_id: "N7", html_url: `${URL}#issuecomment-7`, body, user: { login: request.login ?? "kvokka" }, ...truth };
  await command.body(asked(body, request), { id: "run" }).run();
  return calls;
};
const made = (body, viewerDidAuthor = true) => ({ body, viewerDidAuthor });
const at = (body, comments = []) => ({ title: "A shop", ...body, comments: { nodes: comments } });
const run = (workflow, id, more = {}) => ({ workflow, id, key: "k", tags: [], endedAt: null, ...more });

// Nothing starts for anyone else, on an edit, in another repository, on a pull request, or on a request made up.
issue = at(made("Sell things.", false));
runs = [];
await assert.rejects(on("/t3 program", { login: "stranger" }), /skipped/);
await assert.rejects(on("/t3 program", { action: "edited" }), /skipped/);
await assert.rejects(on("/t3 program", { repo: "o/r" }), /skipped/);
await assert.rejects(on("please stop"), /skipped/);
await assert.rejects(on("/t3 stop!", { truth: { user: { login: "stranger" } } }), /skipped/);
await assert.rejects(on("/t3 program", { truth: { html_url: "https://github.com/umum-ai/sandcastle/pull/3#issuecomment-7" } }), /skipped/);
assert.deepEqual(calls, []);

// An issue of the owner is the goal of a new program; the reply carries the marker a later command finds it by.
const [, [, name, input], [, reply]] = await on("/t3 program");
assert.equal(name, "program");
assert.deepEqual({ ...input, root: "" }, { root: "", issue: URL, goal: "A shop\n\nSell things." });
assert.match(reply, /<!-- t3 program abcdef01 started abcdef0123456789 -->/);
assert.equal((await on("/t3 epic"))[1][2].goal, undefined);
// A marker someone else wrote says nothing.
issue = at(made("Sell things.", false), [made("<!-- t3 program 99999999 m1 plan -->", false)]);
assert.equal((await on("/t3 program"))[1][2].program, undefined);

// The program's own issue, its body edited in a browser: it goes on with its goal.
issue = at(made(`${programBody("docs/PRD.md\nwith care", "program/3d52c6a8")}\n\n<!-- t3 program 3d52c6a8 -->`.replaceAll("\n", "\r\n")));
assert.deepEqual({ ...(await on("/t3 program"))[1][2], root: "" }, { root: "", issue: URL, goal: "docs/PRD.md\nwith care", program: "3d52c6a8" });
await on("/t3 epic");
assert.match(replies()[0], /belongs to the program `3d52c6a8`/);
await on("/t3 stop");
assert.match(replies()[0], /Nothing runs/);

// A stop waits for the milestone; a shouted one does not. Both find the run by the program's tag, ended runs left out.
runs = [run("program", "r2", { tags: ["program-3d52c6a8"] }), run("program", "r1", { tags: ["program-3d52c6a8"], endedAt: "then" }), run("program", "other")];
for (const soft of ["/t3 stop", "/t3 Stop\n"]) {
  assert.deepEqual((await on(soft)).map(([what]) => what), ["seen", "reply"]);
  assert.deepEqual([...records], [["program-stops/r2", `${URL}#issuecomment-7`]]);
}
for (const hard of ["/t3 stop!", "/t3 STOP", "/t3 STOP!!!!!!!!"]) {
  assert.deepEqual(await on(hard), [["seen"], ["cancel", "r2"]]);
  assert.equal(records.size, 0);
}
// So it does from the issue of a milestone, and from one the milestone's epic made.
issue = at(made("Milestone 4\n\n<!-- t3 program 3d52c6a8 m4 -->"), [made("<!-- t3 epic e1 plan -->")]);
assert.deepEqual(await on("/t3 stop!"), [["seen"], ["cancel", "r2"]]);
await on("/t3 program");
assert.match(replies()[0], /on the program's own issue/);
issue = at(made("<!-- t3 epic e1 root -->"));
runs.push(run("epic", "e1", { key: "3d52c6a8/m4" }));
assert.deepEqual(await on("/t3 stop!"), [["seen"], ["cancel", "r2"]]);

// An epic of its own: the newest of the issue, which no second one joins and which starts nothing after it.
issue = at(made("Feature", false), [made("<!-- t3 epic e0 end -->"), made("<!-- t3 epic e1 plan -->"), made("thanks", false)]);
runs = [run("epic", "e1"), run("epic", "e0", { endedAt: "then" })];
for (const start of ["/t3 epic", "/t3 program"]) {
  await on(start);
  assert.match(replies()[0], /epic `e1` is still under way/);
}
await on("/t3 stop");
assert.match(replies()[0], /goes on to its end/);
assert.deepEqual(await on("/t3 stop!"), [["seen"], ["cancel", "e1"]]);

// What is no command gets the list of them.
for (const odd of ["/t3", "/t3 program now", "/t3 program!", "/t3 start"]) {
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
