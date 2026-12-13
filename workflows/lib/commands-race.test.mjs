// Separate webhook journals share one T3 store. A pause frees the concurrency slot.
import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mock } from "node:test";
import { fakeStep, records, replay } from "./test-runtime.mjs";

const dir = mkdtempSync(join(tmpdir(), "commands-"));
process.on("exit", () => rmSync(dir, { recursive: true, force: true }));
const root = join(dir, "o", "shop");
mkdirSync(root, { recursive: true });
const url = "https://github.com/o/shop/issues/1";
let body, issue, runs, starts, fail;
const replies = [], cancelled = [];
mock.method(childProcess, "execFile", (file, args, _, done) => {
  assert.equal(file, "gh");
  const send = (data) => done(null, JSON.stringify(data), "");
  if (args[1].startsWith("repos/")) {
    const id = args[1].split("/").at(-1);
    return send({ node_id: "N" + id, html_url: url + "#issuecomment-" + id, body, user: { login: "kvokka" } });
  }
  if (args[1] === "graphql") return send({ data: { resource: issue } });
  assert.equal(args[1], "comment");
  if (fail === "reply") return done({ code: 1 }, "", "reply lost");
  replies.push(args.at(-1));
  done(null, url, "");
});
syncBuiltinESMExports();
Object.assign(T3, {
  webhook: () => ({}), subject: () => Effect.void,
  stop: (reason) => Effect.fail(new Error(reason)),
  runs: ({ workflow, keyPrefix = "", tag }) => Effect.sync(() =>
    runs.filter((r) => r.workflow === workflow && r.key.startsWith(keyPrefix) && (!tag || r.tags?.includes(tag)))),
  cancel: (id) => Effect.sync(() => cancelled.push(id)),
  start: ({ name: workflow }, _, { key }) => Effect.sync(() => {
    starts++;
    if (fail === "before") throw Error("before start");
    runs.push({ workflow, key, id: "beef0000", endedAt: null });
    if (fail === "after") throw Error("after start");
    return { runId: "beef0000" };
  }),
});
const { ROOTS } = await import("./connected.mjs");
ROOTS.clear();
ROOTS.set("o/shop", root);
const { default: command } = await import("../github-comment.mjs");
const { default: program } = await import("../program.mjs");
const webhook = (id, text) => {
  const history = replay();
  const step = T3.step;
  const request = {
    headers: { "x-github-event": "issue_comment" },
    body: JSON.stringify({ action: "created", repository: { full_name: "o/shop" }, comment: { id, body: text, user: { login: "kvokka" } } }),
  };
  return (between) => {
    body = text;
    T3.step = fakeStep((name, options, effect) => step(name, options,
      name === "stop" && between ? Effect.andThen(Effect.sync(between), effect) : effect));
    return history.run(command.body(request, { id: "command" + id }));
  };
};
const reset = () => {
  records.clear();
  issue = { title: "Buy", body: "", viewerDidAuthor: false, comments: { nodes: [], pageInfo: { hasNextPage: false } } };
  runs = [];
  starts = cancelled.length = replies.length = 0;
};
for (const failure of ["before", "after", "reply"]) {
  reset();
  const first = webhook(1, "/t3 epic");
  fail = failure;
  await assert.rejects(first(), /before start|after start|reply lost/);
  fail = null;
  runs.unshift({ workflow: "epic", key: "github/N10", id: "unrelated", endedAt: null });
  await webhook(2, "/t3 epic")();
  assert.match(replies[0], /command1/);
  assert.equal(starts, 1);
  if (failure !== "before") {
    await webhook(3, "/t3 stop!")();
    assert.deepEqual(cancelled, ["beef0000"]);
  }
  await first();
  assert.equal(starts, failure === "before" ? 2 : 1);
  assert.match(replies.at(-1), /epic beef0000 started beef0000/);
  await command.onEnd({}, { id: "command1", outcome: "completed" }).run();
  assert.equal(records.size, 0);
}

reset();
fail = "before";
const interrupted = webhook(1, "/t3 epic");
await assert.rejects(interrupted(), /before start/);
await command.onEnd({}, { id: "command1", outcome: "cancelled" }).run();
fail = null;
await webhook(2, "/t3 epic")();
await assert.rejects(interrupted(), /Lost the start reservation/);
assert.equal(runs.length, 1);

for (const hard of [false, true]) {
  reset();
  issue.comments.nodes.push({ viewerDidAuthor: true, body: "<!-- t3 program abcd1234 started aa11 -->" });
  runs.push({ workflow: "program", key: "github/N1", id: "aa11", endedAt: null });
  await webhook(2, hard ? "/t3 stop!" : "/t3 stop")(() => {
    runs.push({ workflow: "program", key: "abcd1234/m2/aa11", id: "next", endedAt: null });
    runs.push({ workflow: "program", key: "abcd1234/m2/ff22", id: "restart", endedAt: null });
  });
  assert.deepEqual(cancelled, hard ? ["aa11", "next"] : []);
  assert.equal(records.get("program-stops/aa11").hard, hard);
  // Even a successor dispatched after the cancellation sweep stops before planning.
  const input = { root, goal: "Buy", program: "abcd1234", milestone: 2, chain: "aa11" };
  const history = replay();
  await assert.rejects(history.run(program.body(input, { id: "next" })), /stopped the program before milestone 2/);
  assert.deepEqual([...history.journal.keys()], ["handoff"]);
  T3.step = fakeStep((name, _, effect) => name === "headline" ? Effect.fail(Error("reached planning")) : effect);
  await assert.rejects(program.body({ ...input, chain: "ff22" }, { id: "restart" }).run(), /reached planning/);
}
