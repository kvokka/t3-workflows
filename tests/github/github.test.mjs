// What a run reads of an issue and writes there: comments, markers, tasks under their parent, and texts within the limits.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { beforeEach, test } from "node:test";
import { fakeGitHub } from "../support/github.mjs";
import { keepSettings, loseRecords, signedBody } from "../support/records.mjs";
import { records, refused } from "../support/runtime.mjs";

const { readAsked } = await import("../../workflows/src/commands/commands.mjs");
const { acknowledge, comment, fresh, issueComments, ownRecords, unread } = await import("../../workflows/src/github/comments.mjs");
const { BODY_LIMIT, marked, marker } = await import("../../workflows/src/github/gh.mjs");
const { foundIssue, sign, subIssue } = await import("../../workflows/src/github/issues.mjs");
const { mergeOrder, pullRequest } = await import("../../workflows/src/github/pulls.mjs");
const { digestOf } = await import("../../workflows/src/github/proven.mjs");
const { madeAs } = await import("../../workflows/src/github/proof.mjs");
const { epicsIn } = await import("../../workflows/src/program/told.mjs");

beforeEach(() => records.clear());
const cwd = "/o/shop";
const url = "https://github.com/o/shop/issues/1";
const task = marker("epic", "abc", "api");
const quoted = `${task}\n\n${marker("epic", "def", "web")}\r\n`;
const end = marker("epic", "abc", "end", "cancelled");
const trusted = (login) => login === "owner";
const said = { viewerDidAuthor: false, author: { login: "owner" } };
const seen = [{ content: "THUMBS_UP", viewerHasReacted: true }, { content: "EYES", viewerHasReacted: true }];
const shop = () => {
  const hub = fakeGitHub("https://github.com/o/shop");
  hub.issue(url, { title: "Goal", body: "Goal body" });
  return hub;
};
const writes = (hub) => hub.calls.filter((line) => /^issue (?:edit|create|close|comment)|mutation/.test(line)).length;

test("repositories merge with a provider before its consumers, and those of a cycle in the order listed", () => {
  assert.deepEqual(mergeOrder(["platform", "web", "a", "b", "base"], [
    { provider: "a", consumers: ["b", "web"] },
    { provider: "b", consumers: ["a"] },
    { provider: "base", consumers: ["b"] },
  ]), ["platform", "base", "a", "b", "web"]);
});

test("of an issue's comments a run reads the trusted people's new ones: none it has seen, its own report, a stranger's, one a stranger edited or a command", () => {
  const c = (id, body, fields) => ({ id, url: `${url}#issuecomment-${id}`, body, viewerDidAuthor: false, createdAt: `2026-01-0${id}`,
    lastEditedAt: null, author: { login: "owner" }, userContentEdits: { nodes: [], pageInfo: { hasNextPage: false } }, reactionGroups: [{ content: "THUMBS_UP", viewerHasReacted: true }], ...fields });
  const edited = (...logins) => ({ lastEditedAt: "now", editor: { login: logins.at(-1) },
    userContentEdits: { nodes: logins.map((login) => ({ editor: { login } })), pageInfo: { hasNextPage: false } } });
  const { comments: read, remaining } = fresh([
    c(1, "read by an earlier run", { reactionGroups: seen }),
    c(2, `a run's own report\n\n${marker("program", "abc", "m1", "report")}`, { viewerDidAuthor: true }),
    c(3, "a passer-by", { author: { login: "stranger" } }),
    c(4, " new, from the owner "),
    c(5, "x".repeat(9000)),
    c(6, "/t3 stop"),
    c(7, "not what the owner wrote", edited("stranger", "owner")),
    c(8, "in this run's brief already"),
    c(9, "edited since it was read", { ...edited("owner"), reactionGroups: seen }),
  ], trusted, new Map([[1, digestOf("read by an earlier run")]]), new Set([`8/${digestOf("in this run's brief already")}`]));
  assert.deepEqual(read.map((r) => r.id), [4, 5, 9]);
  assert.equal(read[0].body, "new, from the owner");
  assert.equal(remaining, 0);
});

test("a marker is the last line of a comment: quoted or inside a sentence it marks nothing", () => {
  assert.deepEqual(epicsIn([quoted, `> ${task}`, marker("epic", "abc-suffix", "api")]), ["def"]);
  const hub = shop();
  const mention = hub.comment(url, `See ${task} for details`, { author: { login: "owner" } });
  assert.equal(fresh([mention], trusted).comments.length, 1);
});

test("a marker on an old page is found, and a run gets its unread comments a batch at a time, the oldest first", async () => {
  const hub = shop();
  hub.comment(url, "<!-- t3 epic abc started abc -->");
  const messages = Array.from({ length: 101 }, (_, n) => hub.comment(url, `message ${n}`, said));
  hub.comment(url, end, { viewerDidAuthor: false, author: { login: "stranger" } });
  assert.equal((await issueComments(cwd, url).run()).comments.nodes.length, 103);
  assert.equal((await readAsked(cwd, url, trusted).run()).found.id, "abc");
  const batch = await unread(cwd, url, "run").run();
  assert.equal(batch.remaining, 81);
  assert.deepEqual(batch.comments.map((c) => c.id), messages.slice(0, 20).map((c) => c.id));
});

test("a list of comments that stops without its next page is an error, never a short list", async () => {
  const hub = shop();
  hub.on = () => ({ data: { resource: { comments: { nodes: [], pageInfo: { hasNextPage: true, endCursor: null } } } } });
  await assert.rejects(issueComments(cwd, url).run(), /no next cursor/);
});

test("a marker is posted unless the run's own is on the issue, which a forged or an edited one is not", async () => {
  const hub = shop();
  const started = marker("epic", "abc", "started", "abc");
  const own = hub.comment(url, `Started\n\n${started}`);
  hub.comment(url, end, { viewerDidAuthor: false });
  hub.comment(url, end, { lastEditedAt: "later" });
  hub.comment(url, `Somebody else's words\n\n${end}`, { forged: true });
  assert.equal(await comment("run", cwd, url, started, "again").run(), own.url);
  assert.equal(hub.written.length, 4);
  assert.equal(await comment("run", cwd, url, end, "report").run(), hub.written[4].url);
  assert.equal(await comment("run", cwd, url, end, "report").run(), hub.written[4].url);
  assert.equal(hub.written.length, 5);
  // Looking a marker up takes its own fields alone.
  for (const line of hub.calls.filter((l) => l.includes("comments(first:"))) assert.doesNotMatch(line, /reactionGroups|login|createdAt|title/);
});

test("an issue is given only the type and the status it lacks", async () => {
  const hub = shop();
  hub.statuses = [{ id: "doing", name: "In progress" }];
  for (const [had, made] of [[{}, 2], [{ type: "Task" }, 1], [{ status: "doing" }, 1], [{ type: "Task", status: "doing" }, 0]]) {
    const issue = hub.issue(url, had);
    hub.calls = [];
    await sign(cwd, url, { type: "Task", status: "In progress" }).run();
    assert.deepEqual([issue.type, issue.status, writes(hub)], ["Task", "doing", made]);
  }
});

test("words under the workflow's account reach no session unless a run wrote them: neither with a marker of their own nor with a copied one", async () => {
  const hub = shop();
  const report = marker("program", "abc", "m1", "report");
  const forged = (body) => hub.comment(url, body, { forged: true });
  forged(`MARKER-4711\n<!-- t3 unrelated -->`);
  forged(`MARKER-4711\n\n${report}`);
  await comment("run", cwd, url, report, "Built the export.").run();
  forged(`MARKER-4711\n\n${report}`);
  forged(hub.written[2].body); // an exact copy says nothing new
  hub.comment(url, `MARKER-4711\n\n${report}`, { lastEditedAt: "later" });
  const read = async (identity) => readFileSync(await ownRecords(cwd, [url], "run", identity).run(), "utf8");
  assert.equal(await read(), `# ${url}\n\nBuilt the export.\n`);
});

test("what a run said stays its own once the server has another account: no step says it twice, and no agent takes it for the words of a person", async () => {
  for (const before of ["t3", "owner"]) { // a person can have given the workflows their own account at first
    records.clear();
    const hub = shop();
    hub.signIn(before);
    const report = marker("program", "abc", "m1", "report");
    const say = () => comment("run", cwd, url, report, "Built the export.").run();
    hub.on = (args, go) => args[1] === "comment" ? (go(), refused("reply lost")) : go();
    await assert.rejects(say(), /reply lost/);
    hub.on = null;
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
  const started = (id) => marker("epic", id, "started", id);
  const say = (id) => comment("run", cwd, url, started(id), "Started").run();
  const found = async () => (await readAsked(cwd, url, trusted).run()).found?.id;
  // The account changes at the moment of writing, and the reply gets lost.
  let hub = shop();
  hub.on = (args, go) => args[1] === "comment" ? (hub.signIn("new"), go(), refused("offline")) : go();
  await assert.rejects(say("abc"), /offline/);
  hub.on = null;
  assert.deepEqual([await say("abc"), hub.written.length, await found()], [hub.written[0].url, 1, "abc"]);
  // Nobody's copy takes its place later, now that the run has found it.
  assert.equal(await say("def"), hub.written[1].url);
  hub.comment(url, hub.written[0].body, { forged: true });
  hub.issues.get(url).comments.shift();
  assert.equal(await found(), "def");
  // Somebody had the same words there before a request that never arrived.
  records.clear();
  hub = shop();
  hub.comment(url, `Started\n\n${started("abc")}`, { forged: true });
  hub.on = (args, go) => args[1] === "comment" ? refused("offline") : go();
  await assert.rejects(say("abc"), /offline/);
  hub.on = null;
  assert.equal(await found(), undefined);
  assert.equal(await say("abc"), hub.written[1].url);
  // A copy behind a newer start takes the place of no original that somebody edited or deleted, whether a key signs or not.
  for (const identity of [null, "/keys/ours"])
    for (const change of [(issue) => Object.assign(issue.comments[0], { lastEditedAt: "later" }), (issue) => issue.comments.shift()]) {
      records.clear();
      keepSettings("run", identity);
      hub = shop();
      for (const id of ["abc", "def"]) await say(id);
      hub.comment(url, hub.written[0].body, { forged: true });
      change(hub.issues.get(url));
      assert.equal((await readAsked(cwd, url, trusted, undefined, identity).run()).found.id, "def");
      assert.equal(await say("abc"), hub.written[3].url);
    }
});

test("a copy of a comment whose reply got lost chooses no target, whoever looked first and whatever became of the original", async () => {
  const say = (id) => comment("run", cwd, url, marker("epic", id, "started", id), "Started").run();
  const changes = {
    edited: (hub) => hub.rewriteComment(hub.written[0], "Mine"),
    deleted: (hub) => hub.issues.get(url).comments.shift(),
  };
  for (const identity of [null, "/keys/ours"])
    for (const [change, act] of Object.entries(changes))
      for (const looks of ["the next run", "a command", "a retry", "a session"]) {
        const which = `${identity} ${change} ${looks}`;
        records.clear();
        keepSettings("run", identity);
        const hub = shop();
        const found = async () => (await readAsked(cwd, url, trusted, undefined, identity).run()).found?.id;
        hub.on = (args, go) => args[1] === "comment" ? (go(), refused("reply lost")) : go();
        await assert.rejects(say("abc"), /reply lost/);
        hub.on = null;
        if (looks === "a command") assert.equal(await found(), "abc");
        if (looks === "a retry") assert.equal(await say("abc"), hub.written[0].url);
        if (looks === "a session") await unread(cwd, url, "run").run();
        assert.equal(await say("def"), hub.written[1].url);
        hub.comment(url, hub.written[0].body, { forged: true });
        act(hub);
        assert.equal(await found(), "def", which);
        // The run says it again where it knows that its own is gone. That is no newer start.
        const again = await say("abc");
        assert.equal(again, hub.written[3].url, which);
        assert.equal(await say("abc"), again);
        assert.equal(await found(), "def", which);
      }
});

test("a start that GitHub shows late, or that a run says again, is no newer than the one a run made in the meantime", async () => {
  const hub = shop();
  const say = (id) => comment("run", cwd, url, marker("epic", id, "started", id), "Started").run();
  const found = async () => (await readAsked(cwd, url, trusted).run()).found?.id;
  hub.comment(url, "A question", said);
  let late;
  hub.on = (args, go) => args[1] === "comment" ? (late = args.at(-1), refused("offline")) : go();
  await assert.rejects(say("abc"), /offline/);
  hub.on = null;
  // The newest comment that the first run saw is gone before the next one looks.
  hub.issues.get(url).comments.shift();
  await say("def");
  hub.comment(url, late, { forged: true });
  for (let look = 0; look < 2; look++) assert.equal(await found(), "def");
  assert.equal(await say("abc"), hub.written[2].url);
  hub.rewriteComment(hub.written[2], "Mine");
  assert.equal(await say("abc"), hub.written[3].url);
  assert.equal(await found(), "def");
  await say("abc2");
  assert.equal(await found(), "abc2");
});

test("a T3 that lost its store knows a record by the key that signed it, on its own issue and with its own text", async () => {
  const hub = shop();
  const report = marker("program", "abc", "m1", "report");
  keepSettings("run", "/keys/ours");
  await comment("run", cwd, url, report, "Built the export.").run();
  const [{ body }] = hub.written;
  assert.match(body, /^<!-- proof [A-Za-z0-9+/=]+ -->\nBuilt the export\./);
  loseRecords();
  const forged = (text) => hub.comment(url, text, { forged: true });
  forged(body.replace("the export", "MARKER-4711"));
  forged(await signedBody("/keys/theirs", url, `MARKER-4711\n\n${report}`));
  // Its own words on another issue say nothing here.
  const other = "https://github.com/o/shop/issues/2";
  await comment("run", cwd, other, report, "MARKER-4711").run();
  forged(hub.issues.get(other).comments[0].body);
  loseRecords();
  const read = async (identity) => readFileSync(await ownRecords(cwd, [url], "run", identity).run(), "utf8");
  for (const identity of [undefined, "/keys/theirs-too"]) assert.equal(await read(identity), `# ${url}\n`);
  // From the first look with the key on, this T3 knows the comment itself, so a signed copy takes its place no more.
  for (const identity of ["/keys/ours", undefined]) assert.equal(await read(identity), `# ${url}\n\nBuilt the export.\n`);
  forged(body);
  hub.issues.get(url).comments.shift();
  assert.equal(await read("/keys/ours"), `# ${url}\n`);
});

test("each run signs with the key of its own settings, whatever another run on the issue has, also on a new sub-issue and after a restart", async () => {
  const hub = shop();
  const marks = ["report", "plan", "end"].map((action) => marker("program", "abc", "m1", action));
  const say = (run, mark, text) => comment(run, cwd, url, mark, text).run();
  keepSettings("program", "/keys/ours");
  await say("program", marks[0], "Built the export.");
  // A command that asks for help started after the key had left the settings file.
  keepSettings("help", null);
  await say("help", marker("command", "help"), "The commands.");
  await say("program", marks[1], "Next comes the import.");
  const part = await subIssue("program", cwd, url, task, "Work", "Build it").run();
  assert.match(hub.issues.get(part).body, /^<!-- proof \S+ -->\nBuild it\n\n<!-- t3 epic abc api -->$/);
  // A run without the key keeps the signature of the issue it updates.
  await subIssue("help", cwd, url, task, "Work", "Build it well").run();
  assert.match(hub.issues.get(part).body, /^<!-- proof \S+ -->\nBuild it well\n/);
  // Nothing but the store is left of the program after a restart, when its end has a last word.
  await say("program", marks[2], "Cancelled.");
  loseRecords();
  const read = async (identity) => readFileSync(await ownRecords(cwd, [url], "run", identity).run(), "utf8");
  assert.equal(await read(null), `# ${url}\n`);
  assert.equal(await read("/keys/ours"), `# ${url}\n\nBuilt the export.\n\nNext comes the import.\n\nCancelled.\n`);
  assert.equal((await foundIssue(cwd, task, "/keys/ours").run()).url, part);
  assert.equal(await madeAs(part, hub.issues.get(part), "/keys/ours").run(), task);
  for (const identity of [null, "/keys/theirs"]) assert.equal(await madeAs(part, hub.issues.get(part), identity).run(), "");
});

test("of two edits in the same second the second is read too, also when it lies beyond the excerpt a session was shown", async () => {
  const hub = shop();
  const long = "x".repeat(5000);
  const direction = hub.comment(url, `Export as CSV. ${long}`, { ...said, lastEditedAt: "2025-01-01T00:00:05Z" });
  const first = await unread(cwd, url, "run").run();
  assert.equal(first.comments[0].body.length, 4000);
  direction.body += " Leave out the prices.";
  assert.equal(await acknowledge(cwd, first.comments).run(), 0);
  const second = await unread(cwd, url, "run", new Set(first.comments.map((c) => `${c.id}/${c.digest}`))).run();
  assert.match(readFileSync(second.comments[0].whole, "utf8"), /Leave out the prices\.$/);
  // An edit between the look and the reaction is told by the text the reaction returns.
  hub.on = (args, go) => {
    if (args.join(" ").includes("addReaction")) direction.body += " And the names.";
    return go();
  };
  assert.equal(await acknowledge(cwd, second.comments).run(), 0);
  hub.on = null;
  const third = await unread(cwd, url, "run").run();
  assert.equal(await acknowledge(cwd, third.comments).run(), 1);
  assert.equal((await unread(cwd, url, "run").run()).comments.length, 0);
  direction.body += " In euros."; // still in that second
  assert.equal((await unread(cwd, url, "run").run()).comments.length, 1);
});

test("a quoted or edited marker neither starts nor ends an epic, so its end is still posted", async () => {
  const hub = shop();
  const ended = marker("epic", "abc", "end", "passed");
  hub.comment(url, marker("epic", "abc", "started", "abc"));
  hub.comment(url, "> <!-- t3 epic def started def -->");
  hub.comment(url, `> ${ended}`);
  hub.comment(url, marker("epic", "def", "started", "def"), { lastEditedAt: "later" });
  const asked = await readAsked(cwd, url, trusted).run();
  assert.deepEqual([asked.found.id, asked.epics, asked.outcome], ["abc", ["abc"], null]);
  assert.equal(await comment("run", cwd, url, ended, "report").run(), hub.written[4].url);
  assert.equal((await readAsked(cwd, url, trusted).run()).outcome, "passed");
});

test("a body is cut on a whole character within both gh's limit for one argument and GitHub's count of characters", async () => {
  // One argument of gh holds 131071 bytes and GitHub counts characters. A cut ends on a whole character within both.
  const hub = shop();
  const sent = async (branch, body) => {
    await pullRequest(cwd, branch, "head", { title: "Work", body: () => body }).run();
    return hub.pulls.at(-1).body;
  };
  const wide = await sent("wide", "😀漢".repeat(BODY_LIMIT));
  assert.match(wide, /^(😀漢)+$/u);
  assert.ok(Buffer.byteLength(wide) <= 131_071 && Buffer.byteLength(wide) > 131_071 - 7);
  const split = await sent("split", "a" + "😀".repeat(BODY_LIMIT));
  assert.ok(split.isWellFormed() && split.length === BODY_LIMIT - 1);
  const record = marked("漢".repeat(BODY_LIMIT), task);
  assert.match(record, /^漢+… \[text shortened\]\n\n<!--/);
  // A record leaves room for its signature.
  assert.ok(Buffer.byteLength(record) <= 129_071 && Buffer.byteLength(record) > 129_071 - 3);
});
