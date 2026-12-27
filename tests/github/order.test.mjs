// In which order runs said something on an issue, by which a command finds the newest start, a stop its target, and a
// program the last record. GitHub shows late requests, repeats and copies elsewhere.
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { changes, copy, find, hub, KEY, lose, remove, said, say, scene, trusted } from "../support/comments.mjs";
import { keepSettings, loseRecords } from "../support/records.mjs";
import { records, signatureBy } from "../support/runtime.mjs";
import { cwd, url } from "../support/texts.mjs";

const { readAsked } = await import("../../workflows/src/commands/commands.mjs");
const { EpicInput } = await import("../../workflows/src/epic/schema.mjs");
const { comment } = await import("../../workflows/src/github/comments.mjs");
const { marker } = await import("../../workflows/src/github/gh.mjs");
const { digestOf, recordsKey } = await import("../../workflows/src/github/proven.mjs");
const { closureMark } = await import("../../workflows/src/github/record.mjs");
const { remember } = await import("../../workflows/src/github/saved-input.mjs");
const { leftOf } = await import("../../workflows/src/program/left.mjs");
const { settledAt } = await import("../../workflows/src/program/told.mjs");

beforeEach(() => scene());

test("a start that GitHub shows late, or that a run says again, is no newer than the one a run made in the meantime", async () => {
  hub.comment(url, "A question", said);
  const late = await lose(() => say("abc"), true);
  // The newest comment that the first run saw is gone before the next one looks.
  remove();
  await say("def");
  copy(late);
  for (let look = 0; look < 2; look++) assert.equal(await find(), "def");
  assert.equal(await say("abc"), hub.written[2].url);
  hub.rewriteComment(hub.written[2], "Mine");
  assert.equal(await say("abc"), hub.written[3].url);
  assert.equal(await find(), "def");
  await say("abc2");
  assert.equal(await find(), "abc2");
});

test("an attempt has the place of its first word, whichever of its comments arrives first, and also when its text differs in each request", async () => {
  const late = await lose(() => say("abc"), true);
  await say("def");
  await say("abc", "input");
  copy(late);
  assert.equal(await find(), "def");
  // A sealed input gets another envelope each time.
  scene(KEY);
  keepSettings("abc", KEY);
  const save = () => remember({ workflow: "epic", id: "abc", run: "abc", issue: url }, EpicInput, { project: cwd, task: "Build" }, { commands: { identity: KEY } }).run();
  await lose(save, true);
  await say("def");
  await save();
  assert.equal(await find(KEY), "def");
  remove();
  assert.equal(await find(KEY), "abc");
});

test("a stop that waits keeps the start it was written for when a run says that one again behind the stop", async () => {
  await say("abc");
  await say("def", "input");
  const { id, createdAt } = hub.comment(url, "/t3 stop!", said);
  const stop = { node: id, at: createdAt };
  assert.equal(await find(null, stop), "def");
  remove(hub.written[1]);
  await say("def", "input");
  // A person started that epic in T3, so no command on the issue proves it.
  T3.runs = ({ keyPrefix }) => Effect.succeed(keyPrefix ? [] : [{ workflow: "epic", key: "direct", id: "def", startedAt: "2024-12-31T23:59:00Z" }]);
  assert.equal(await find(null, stop), "def");
});

test("a T3 that lost its store knows the order by the signed texts, and a signed copy stands in the place of its original", async () => {
  for (const [change, act] of Object.entries(changes)) {
    scene(KEY);
    for (const id of ["abc", "def"]) await say(id);
    loseRecords();
    copy();
    act();
    assert.equal(await find(KEY), "def", change);
  }
  // Both looked at an empty issue, and the first request arrived last.
  scene(KEY);
  const late = await lose(() => say("abc"), true);
  await say("def");
  copy(late);
  loseRecords();
  assert.equal(await find(KEY), "def");
  // Each text has its place under the signature. One without it counts for nothing.
  assert.match(late, /^<!-- proof \S+ -->\nStarted\n\n<!-- said \S+ 0 0 -->\n<!-- t3 epic abc started abc -->$/);
  const bare = `Started\n\n${marker("epic", "fff", "started", "fff")}`;
  copy(`<!-- proof ${signatureBy(KEY, `${url}\n${bare}`)} -->\n${bare}`);
  assert.equal(await find(KEY), "def");
});

test("the last of two closing records decides in a new T3, also with a copy of the first one behind a page of comments", async () => {
  scene(KEY);
  const ticket = `${url}1`;
  hub.issue(ticket, { parent: url, viewerDidAuthor: true, state: "CLOSED", stateReason: "COMPLETED", body: marker("program", "abc", "m1") });
  const heads = [{ repo: "platform", head: "a".repeat(40) }];
  for (const [m, fell] of [["m1", true], ["m1.2", false]]) await comment("run", cwd, ticket, closureMark("abc", m, "merge", fell, heads, null), "Closed").run();
  const [first] = hub.written;
  for (const key of [...records.keys()]) if (key.startsWith("records/") && records.get(key).said) records.set(key, { ...records.get(key), said: [] });
  for (let i = 0; i < 100; i++) hub.comment(ticket, "ok", said);
  hub.comment(ticket, first.body, { forged: true });
  hub.issues.get(ticket).comments.shift();
  assert.equal((await settledAt(cwd, url, "abc", 1, KEY).run()).fell, false);
});

test("two runs that say something at the same time get a place each, in the order of the store", async () => {
  scene(KEY);
  keepSettings("other", KEY);
  // The first request waits for the second one, so GitHub has them the other way round.
  let release;
  hub.on = (args, go) => {
    if (args[1] !== "comment") return go();
    if (!release) return new Promise((done) => { release = () => done(go()); });
    const answer = go();
    release();
    return answer;
  };
  const start = (run, id) => comment(run, cwd, url, marker("epic", id, "input", id), "Started").run();
  await Promise.all([start("run", "abc"), start("other", "def")]);
  const { said: [, last] } = records.get(recordsKey(url));
  assert.equal(await find(KEY), last.of === digestOf(marker("epic", "def", "input", "def")) ? "def" : "abc");
  assert.deepEqual(records.get(recordsKey(url)).said.map(({ after, turn }) => [after, turn]), [[0, 0], [0, 1]]);
});

test("where two T3 servers gave the same place, a copy leaves the newest start as it was", async () => {
  scene(KEY);
  const text = await lose(() => say("abc", "input"), true);
  loseRecords();
  await say("def", "input");
  copy(text);
  loseRecords();
  const newest = await find(KEY);
  copy();
  remove();
  loseRecords();
  assert.equal(await find(KEY), newest);
});

test("a new T3 keeps the turn of what it reads, also when a run says that again", async () => {
  scene(KEY);
  const late = await lose(() => say("abc"), true);
  await say("def");
  const original = copy(late);
  loseRecords();
  assert.equal(await find(KEY), "def");
  remove(original);
  await say("abc");
  assert.equal(await find(KEY), "def");
});

test("an attempt keeps the place of its first word once that comment is gone, also before a stop that waits", async () => {
  await say("abc");
  await say("def", "input");
  await say("abc", "input");
  assert.equal(await find(), "def");
  hub.rewriteComment(hub.written[0], "Edited");
  assert.equal(await find(), "def");
  const { id: node, createdAt: at } = hub.comment(url, "/t3 stop!", said);
  await say("def");
  remove(hub.written[1]);
  T3.runs = () => Effect.succeed([]);
  assert.equal(await find(null, { node, at }), "def");
});

test("a comment without its first text proves nothing before a stop", async () => {
  await say("abc");
  await lose(() => say("def", "input"), true);
  hub.rewriteComment(copy("Other"), "Changed").created = null;
  const { id: node, createdAt: at } = hub.comment(url, "/t3 stop!", said);
  await say("def", "input");
  T3.runs = () => Effect.succeed([]);
  assert.equal(await find(null, { node, at }), "abc");
});

test("of several starts that saw the same newest comment the last one counts, in whatever order they arrive", async () => {
  const ids = ["a1", "b2", "c3", "d4", "e5", "f6"];
  const texts = [];
  for (const id of ids) texts.push(await lose(() => say(id), true));
  for (const text of texts.toReversed()) copy(text);
  assert.equal(await find(), "f6");
});

test("the epics before go on newest first by their first words, so the answers of the owner stay in order", async () => {
  await say("abc");
  await say("def", "input");
  await say("abc", "input");
  remove();
  const { found, epics } = await readAsked(cwd, url, trusted).run();
  assert.deepEqual([found.id, epics], ["def", ["def", "abc"]]);
  for (const id of epics) records.set(`epic/${id}/answers`, [{ at: "plan-1", said: id }]);
  const { planAnswers } = await leftOf({}, "HEAD", epics.map((id) => ({ id, workflow: "epic" })), "run", "begun").run();
  assert.equal(planAnswers, "abc\ndef");
});

test("a new T3 keeps a turn other than the first one, for each text that says the same again", async () => {
  scene(KEY);
  const late = await lose(() => say("def"), true);
  await say("abc");
  copy(late);
  loseRecords();
  assert.equal(await find(KEY), "abc");
  remove();
  await say("abc");
  assert.match(hub.written.at(-1).body, /<!-- said \S+ 0 1 -->/);
  loseRecords();
  assert.equal(await find(KEY), "abc");
});

test("a stop finds the newest signed start also after the server had another account for a while", async () => {
  scene(KEY);
  await say("abc");
  hub.signIn("new");
  await say("def");
  loseRecords();
  hub.signIn("t3");
  assert.equal(await find(KEY), "abc");
  hub.signIn("new");
  assert.equal(await find(KEY), "def");
  const { id: node, createdAt: at } = hub.comment(url, "/t3 stop!", said);
  T3.runs = ({ keyPrefix }) => Effect.succeed(keyPrefix ? [] : [{ workflow: "epic", key: "direct", id: "def", startedAt: "2024-12-31T23:59:00Z" }]);
  assert.equal(await find(KEY, { node, at }), "def");
});
