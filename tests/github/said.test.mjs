// Which comments on an issue are of a run. Replies and requests get lost or arrive late. People and programs copy, edit and
// delete comments under the same account.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { beforeEach, test } from "node:test";
import { changes, copy, find, hub, KEY, lose, remove, said, say, scene } from "../support/comments.mjs";
import { loseRecords } from "../support/records.mjs";
import { refused } from "../support/runtime.mjs";
import { cwd, url } from "../support/texts.mjs";

const { comment, ownRecords, unread } = await import("../../workflows/src/github/comments.mjs");
const { marker } = await import("../../workflows/src/github/gh.mjs");
const { closureMark } = await import("../../workflows/src/github/record.mjs");
const { settledAt } = await import("../../workflows/src/program/told.mjs");

beforeEach(() => scene());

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

test("an address that a look has proven stays, whatever somebody removes from the history of another comment", async () => {
  scene(KEY);
  await say("abc");
  hub.rewriteComment(hub.written[0], "Edited");
  const second = await say("abc");
  loseRecords();
  assert.equal(await find(KEY), "abc");
  hub.written[0].created = null;
  assert.deepEqual([await find(KEY), await say("abc"), hub.written.length], ["abc", second, 2]);
});

test("a signed copy under a later account of the server counts for nothing where the original still shows", async () => {
  scene(KEY);
  await say("abc");
  hub.signIn("new");
  copy();
  hub.rewriteComment(hub.written[0], "Edited");
  loseRecords();
  assert.equal(await find(KEY), undefined);
});

test("a session that gets the instructions is the first look of a new T3 as well", async () => {
  scene(KEY);
  await say("abc");
  loseRecords();
  await unread(cwd, url, "run").run();
  copy();
  remove();
  assert.equal(await find(KEY), undefined);
});

test("both comments of a request that arrived late and of its repeat are the run's, for a session as well", async () => {
  hub.signIn("owner");
  const late = await lose(() => say("abc"), true);
  await say("abc");
  copy(late);
  hub.signIn("new");
  assert.deepEqual((await unread(cwd, url, "run").run()).comments, []);
});

test("another spelling of the address is the same issue, for the store and for the signature", async () => {
  for (const identity of [null, KEY]) {
    scene(identity);
    const alias = url.replace("shop", "Shop");
    hub.on = (args, go) => go(args.forEach((arg, i) => { args[i] = arg.replace(alias, url); }));
    await comment("run", cwd, alias, marker("review-loop", "abc", "started"), "Started").run();
    if (identity) loseRecords();
    assert.equal(await find(identity), "abc");
  }
});

test("a missing first text leaves no doubt where the store knows the comment, or that of the request", async () => {
  // While one request is on its way, another run and another program write. Both of their comments are edited later.
  hub.on = async (args, go) => {
    if (args[1] !== "comment") return go();
    hub.on = null;
    await comment("run", cwd, url, marker("program", "abc", "m1", "report"), "Built").run();
    copy("Another program");
    go();
    return refused("offline");
  };
  await assert.rejects(say("abc"), /offline/);
  hub.rewriteComment(hub.written[0], "Edited").created = null;
  const [, stranger, own] = hub.written;
  const { comments } = hub.issues.get(url);
  comments.splice(comments.indexOf(stranger), 1);
  assert.equal(await find(), "abc");
  comments.splice(1, 0, stranger);
  hub.rewriteComment(stranger, "Edited").created = null;
  assert.equal(await find(), "abc");
  assert.equal(await say("abc"), own.url);
});

test("an issue that is gone and a comment that GitHub leaves out give an error that says so, and no other one", async () => {
  await say("abc");
  hub.on = (args, go) => {
    const answer = go();
    answer.data?.resource?.comments?.nodes.unshift(null);
    return answer;
  };
  assert.equal(await find(), "abc");
  hub.on = null;
  hub.remove(url);
  await assert.rejects(find(), /GitHub shows no issue at https:/);
});

test("a doubt about a comment ends once its reply shows whose it is", async () => {
  const late = await lose(() => say("abc"), true);
  hub.on = async (args, go) => {
    const answer = go();
    if (args[1] !== "comment") return answer;
    hub.on = null;
    hub.rewriteComment(hub.written[0], "Other").created = null;
    copy(late);
    assert.equal(await find(), undefined);
    return answer;
  };
  await say("def");
  assert.equal(await find(), "abc");
});

test("a comment that the key signed under an earlier account counts again once the server has that one, and its copy never does", async () => {
  scene(KEY);
  await say("abc");
  loseRecords();
  hub.signIn("new");
  const forged = copy();
  assert.equal(await find(KEY), undefined);
  hub.signIn("t3");
  assert.equal(await find(KEY), "abc");
  hub.signIn("new");
  remove();
  assert.equal(await find(KEY), undefined);
  assert.equal(forged.viewerDidAuthor, true);
});

test("a look under another account rules a copy out, also once the original is gone", async () => {
  scene(KEY);
  await say("abc");
  loseRecords();
  hub.signIn("new");
  copy();
  assert.equal(await find(KEY), undefined);
  remove();
  assert.equal(await find(KEY), undefined);
});

test("a milestone whose issue is gone, or with a comment that GitHub leaves out, gives an answer or an error that says so", async () => {
  scene(KEY);
  const ticket = `${url}1`;
  hub.issue(ticket, { parent: url, viewerDidAuthor: true, state: "CLOSED", stateReason: "COMPLETED", body: marker("program", "abc", "m1") });
  await comment("run", cwd, ticket, closureMark("abc", "m1", "merge", true, [{ repo: "platform", head: "a".repeat(40) }], null), "Closed").run();
  const verdict = () => settledAt(cwd, url, "abc", 1, KEY).run();
  hub.on = (args, go) => {
    const answer = go();
    answer.data?.resource?.subIssues?.nodes[0]?.comments?.nodes.unshift(null);
    return answer;
  };
  assert.equal((await verdict()).fell, true);
  hub.on = null;
  hub.remove(url);
  await assert.rejects(verdict(), /GitHub shows no issue at/);
});
