// Which comments on an issue are of a run, and in which order runs said them. Replies and requests get lost or arrive late.
// People and programs copy, edit and delete comments under the same account.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { beforeEach, test } from "node:test";
import { keepSettings, loseRecords } from "../support/records.mjs";
import { records, refused, signatureBy } from "../support/runtime.mjs";
import { cwd, shop, url } from "../support/texts.mjs";

const { readAsked } = await import("../../workflows/src/commands/commands.mjs");
const { EpicInput } = await import("../../workflows/src/epic/schema.mjs");
const { comment, ownRecords, unread } = await import("../../workflows/src/github/comments.mjs");
const { marker } = await import("../../workflows/src/github/gh.mjs");
const { closureMark } = await import("../../workflows/src/github/record.mjs");
const { remember } = await import("../../workflows/src/github/saved-input.mjs");
const { settledAt } = await import("../../workflows/src/program/told.mjs");

const KEY = "/keys/ours";
const trusted = (login) => login === "owner";
const said = { viewerDidAuthor: false, author: { login: "owner" } };
let hub;
const scene = (identity = null) => {
  records.clear();
  keepSettings("run", identity);
  hub = shop();
};
beforeEach(() => scene());
// The run of the epic `id` says that it started, or something else that a command finds it by.
const say = (id, what = "started") => comment("run", cwd, url, marker("epic", id, what, id), "Started").run();
const find = async (identity, stop) => (await readAsked(cwd, url, trusted, stop, identity).run()).found?.id;
// The next comments lose their reply, or with `request` never arrive. Gives the text of the last one.
const lose = async (saying, request) => {
  let text;
  hub.on = (args, go) => args[1] === "comment" ? (text = args.at(-1), !request && go(), refused("offline")) : go();
  await assert.rejects(saying(), /offline/);
  hub.on = null;
  return text;
};
const copy = (body = hub.written[0].body) => hub.comment(url, body, { forged: true });
const remove = (one = hub.written[0]) => { const { comments } = hub.issues.get(url); comments.splice(comments.indexOf(one), 1); };

test("what a run said stays its own once the server has another account: no step says it twice, and no agent takes it for the words of a person", async () => {
  for (const before of ["t3", "owner"]) { // a person can have given the workflows their own account at first
    scene();
    hub.signIn(before);
    const report = marker("program", "abc", "m1", "report");
    const say = () => comment("run", cwd, url, report, "Built the export.").run();
    await lose(say);
    hub.signIn("new");
    // A stranger, and the person again.
    for (const login of ["stranger", "owner"]) hub.comment(url, `${hub.written[0].body}${login === "owner" ? " Fine." : ""}`, { ...said, author: { login } });
    for (let again = 0; again < 2; again++) assert.equal(await say(), hub.written[0].url, before);
    assert.equal(hub.written.length, 3);
    assert.equal(readFileSync(await ownRecords(cwd, [url], "run", null).run(), "utf8"), `# ${url}\n\nBuilt the export.\n`);
    assert.deepEqual((await unread(cwd, url, "run").run()).comments.map((c) => c.url), [hub.written[2].url]);
    // Without the original, the copy of the stranger counts for nothing.
    hub.issues.get(url).comments.shift();
    assert.equal(await say(), hub.written[3].url);
  }
});

test("a comment counts by its own address or by what the run was about to send, never by its words alone", async () => {
  // The account changes at the moment of writing, and the reply gets lost.
  hub.on = (args, go) => args[1] === "comment" ? (hub.signIn("new"), go(), refused("offline")) : go();
  await assert.rejects(say("abc"), /offline/);
  hub.on = null;
  assert.deepEqual([await say("abc"), hub.written.length, await find()], [hub.written[0].url, 1, "abc"]);
  // Nobody's copy takes its place later, now that the run has found it.
  assert.equal(await say("def"), hub.written[1].url);
  copy();
  remove();
  assert.equal(await find(), "def");
  // Somebody had the same words there before a request that never arrived.
  scene();
  copy(`Started\n\n${marker("epic", "abc", "started", "abc")}`);
  await lose(() => say("abc"), true);
  assert.equal(await find(), undefined);
  assert.equal(await say("abc"), hub.written[1].url);
  // A copy behind a newer start takes the place of no original that somebody edited or deleted, whether a key signs or not.
  for (const identity of [null, "/keys/ours"])
    for (const change of [(issue) => Object.assign(issue.comments[0], { lastEditedAt: "later" }), (issue) => issue.comments.shift()]) {
      scene(identity);
      for (const id of ["abc", "def"]) await say(id);
      copy();
      change(hub.issues.get(url));
      assert.equal(await find(identity), "def");
      assert.equal(await say("abc"), hub.written[3].url);
    }
});

const changes = { edited: () => hub.rewriteComment(hub.written[0], "Mine"), deleted: () => remove() };
for (const [reader, look] of Object.entries({
  "a command": (identity) => find(identity),
  "the run that repeats it": () => say("abc"),
  "a run that says something else": () => say("fff", "input"),
  "a session that gets the instructions": () => unread(cwd, url, "run").run(),
  "a session that gets the records": (identity) => ownRecords(cwd, [url], "run", identity).run(),
}))
  test(`once ${reader} has found a comment whose reply got lost, no copy takes its place after an edit or a deletion`, async () => {
    for (const identity of [null, KEY])
      for (const [change, act] of Object.entries(changes)) {
        const which = `${change}, ${identity}`;
        scene(identity);
        await lose(() => say("abc"));
        await look(identity);
        const { body } = hub.written[0];
        act();
        const forged = copy(body);
        assert.notEqual(await find(identity), "abc", which);
        await say("def");
        assert.equal(await find(identity), "def", which);
        // The run says it again, since its own is gone. That is no newer start.
        const again = await say("abc");
        assert.ok(![hub.written[0].url, forged.url].includes(again), which);
        assert.deepEqual([await say("abc"), await find(identity)], [again, "def"], which);
      }
  });

test("of a comment that nobody has looked at, an edit is known by its first text, and a copy that stands for a deleted one is no newer than it was", async () => {
  for (const [change, act] of Object.entries(changes)) {
    scene();
    const text = await lose(() => say("abc"));
    act();
    copy(text);
    assert.equal(await find(), change === "deleted" ? "abc" : undefined, change);
    await say("def");
    copy(text);
    assert.equal(await find(), "def", change);
  }
});

test("a comment whose first text somebody took out of the history can be that of a run, so no copy behind it counts", async () => {
  await say("abc");
  const text = await lose(() => say("def"));
  copy(text);
  hub.rewriteComment(hub.written[1], "Mine").created = null;
  assert.equal(await find(), "abc");
  assert.equal(await say("def"), hub.written[3].url);
  assert.equal(await find(), "def");
});

test("between a look and the request behind it, others can write and edit under the same account, and the lost reply is still found", async () => {
  hub.on = (args, go) => {
    if (args[1] !== "comment") return go();
    hub.on = null;
    hub.rewriteComment(copy("Another program"), "Another program, edited");
    go();
    return refused("offline");
  };
  await assert.rejects(say("abc"), /offline/);
  assert.equal(await find(), "abc");
  assert.equal(await say("abc"), hub.written[1].url);
});

test("a copy under another account stands for nothing, also when nobody has looked before the original went", async () => {
  const text = await lose(() => say("abc"));
  remove();
  hub.comment(url, text, said);
  assert.equal(await find(), undefined);
});

test("a history that GitHub doesn't give at all hides the first text of that comment and nothing else", async () => {
  hub.comment(url, "Mine", { ...said, lastEditedAt: "later" });
  await say("abc");
  hub.on = (args, go) => {
    const answer = go();
    for (const c of answer.data?.resource?.comments?.nodes ?? []) if (c.lastEditedAt) Object.assign(c, { created: null, includesCreatedEdit: false });
    return answer;
  };
  assert.equal(await find(), "abc");
});

test("two looks at the same time end with the original, in whatever order they come to the store", async () => {
  for (const late of [false, true]) {
    scene();
    await lose(() => say("abc"));
    // The first look sees the original, and the second one the copy alone.
    let slow;
    hub.on = (args, go) => {
      const answer = go();
      if (!args.join(" ").includes("comments(first:")) return answer;
      hub.on = null;
      copy();
      remove();
      return late ? new Promise((done) => { slow = () => done(answer); }) : answer;
    };
    const first = find();
    const second = find();
    if (late) assert.equal(await second, "abc"); // nobody can tell yet
    slow?.();
    await Promise.all([first, second]);
    assert.equal(await find(), undefined, late ? "the original last" : "the original first");
  }
});

test("a comment that a run says again is found after a lost reply as well, beside the edited one before it", async () => {
  await say("abc");
  hub.rewriteComment(hub.written[0], "Mine");
  await lose(() => say("abc"));
  assert.equal(await say("abc"), hub.written[1].url);
  assert.equal(hub.written.length, 2);
});

test("a request that never arrived gives no copy of an earlier comment a meaning", async () => {
  await say("abc");
  const { body } = hub.written[0];
  remove();
  await lose(() => say("abc"), true);
  copy(body);
  assert.equal(await find(), undefined);
});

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
  const save = () => remember({ workflow: "epic", id: "abc", run: "run", issue: url }, EpicInput, { project: cwd, task: "Build" }, { commands: { identity: KEY } }).run();
  await lose(save, true);
  await say("def");
  await save();
  assert.equal(await find(KEY), "def");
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
