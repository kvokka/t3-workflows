// What a run reads of an issue and writes there: comments, markers, tasks under their parent, and texts within the limits.
import assert from "node:assert/strict";
import { test } from "node:test";
import { fakeGitHub } from "../support/github.mjs";
import { refused } from "../support/runtime.mjs";

const { readAsked } = await import("../../workflows/src/commands/commands.mjs");
const { comment, fresh, issueComments, unread } = await import("../../workflows/src/github/comments.mjs");
const { BODY_LIMIT, marked, marker } = await import("../../workflows/src/github/gh.mjs");
const { abandon, foundIssue, sign, subIssue } = await import("../../workflows/src/github/issues.mjs");
const { mergeOrder, pullRequest } = await import("../../workflows/src/github/pulls.mjs");
const { epicsIn } = await import("../../workflows/src/program/told.mjs");

const cwd = "/tmp/o/shop";
const url = "https://github.com/o/shop/issues/1";
const task = marker("epic", "abc", "api");
const quoted = `${task}\n\n${marker("epic", "def", "web")}\r\n`;
const end = marker("epic", "abc", "end", "cancelled");
const trusted = (login) => login === "owner";
const said = { viewerDidAuthor: false, author: { login: "owner" } };
const seen = [{ content: "THUMBS_UP", viewerHasReacted: true }, { content: "EYES", viewerHasReacted: true }];
// GitHub with the issue `url`, whose comments come 100 at a time, as the real one gives them.
const shop = () => {
  const hub = fakeGitHub("https://github.com/o/shop");
  hub.issue(url, { title: "Goal", body: "Goal body" });
  hub.on = (args, go) => {
    const answer = go();
    if (!args.join(" ").includes("comments(first:")) return answer;
    const from = Number(args.find((a) => a.startsWith("cursor="))?.slice(7) ?? 0);
    const { resource } = answer.data;
    const { nodes } = resource.comments;
    const pageInfo = { hasNextPage: nodes.length > from + 100, endCursor: String(from + 100) };
    return { data: { resource: { ...resource, comments: { nodes: nodes.slice(from, from + 100), pageInfo } } } };
  };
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
    lastEditedAt: null, editor: null, author: { login: "owner" }, reactionGroups: [{ content: "THUMBS_UP", viewerHasReacted: true }], ...fields });
  const { comments: read, remaining } = fresh([
    c(1, "read by an earlier run", { reactionGroups: seen }),
    c(2, `a run's own report\n\n${marker("program", "abc", "m1", "report")}`, { viewerDidAuthor: true }),
    c(3, "a passer-by", { author: { login: "stranger" } }),
    c(4, " new, from the owner "),
    c(5, "x".repeat(9000)),
    c(6, "/t3 stop"),
    c(7, "not what the owner wrote", { lastEditedAt: "now", editor: { login: "stranger" } }),
    c(8, "in this run's brief already"),
    c(9, "edited since it was read", { lastEditedAt: "now", editor: { login: "owner" }, reactionGroups: seen }),
  ], trusted, new Set([8]));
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
  assert.equal(await comment(cwd, url, started, "again").run(), own.url);
  assert.equal(hub.written.length, 3);
  assert.equal(await comment(cwd, url, end, "report").run(), hub.written[3].url);
  assert.equal(await comment(cwd, url, end, "report").run(), hub.written[3].url);
  assert.equal(hub.written.length, 4);
  // Looking a marker up takes its own fields alone.
  for (const line of hub.calls.filter((l) => l.includes("comments(first:"))) assert.doesNotMatch(line, /reactionGroups|author \{|createdAt|title/);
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

test("a task's issue is the run's own whose body still ends in its marker, and one past the newest page is found by search", async () => {
  const hub = shop();
  hub.issue("quote", { body: quoted, viewerDidAuthor: true });
  hub.issue("changed", { body: quoted, viewerDidAuthor: true });
  hub.issue("fake", { body: task });
  hub.issue("real", { body: task, viewerDidAuthor: true });
  // The list lags behind an edit of `changed`.
  hub.on = (args, go) => args[1] === "list" ? go().map((i) => i.url === "changed" ? { ...i, body: task } : i) : go();
  assert.equal((await foundIssue(cwd, task).run()).url, "real");
  assert.ok(!hub.calls.some((line) => line.includes("--search")));
  hub.on = (args, go) => args[1] === "list" && !args.includes("--search") ? [] : go();
  assert.equal((await foundIssue(cwd, task).run()).url, "real");
});

test("abandoning an epic closes only the open issues the run made for that epic", async () => {
  const hub = shop();
  const part = (address, body, fields) => hub.issue(address, { parent: url, body, viewerDidAuthor: true, ...fields });
  part("real", task);
  part("other epic", quoted);
  part("a quote", `> ${task}`);
  part("a record", marker("epic", "abc", "end", "passed"));
  part("a longer id", marker("epic", "abcd", "web"));
  part("a stranger's", task, { viewerDidAuthor: false });
  part("closed", task, { state: "CLOSED", stateReason: "COMPLETED" });
  assert.deepEqual(await abandon(cwd, url, end, "abc", "Stopped").run(), ["real"]);
  assert.deepEqual([...hub.issues.values()].filter((i) => i.stateReason === "NOT_PLANNED").map((i) => i.url), ["real"]);
  for (const address of [url, "real"]) assert.match(hub.issues.get(address).comments.at(-1).body, /^Stopped\n\n<!-- t3 epic abc end cancelled -->$/);
});

test("a task's issue under another parent is refused, and one a lost reply left unattached is attached before it is edited", async () => {
  const hub = shop();
  const real = hub.issue("real", { title: "Old", body: task, viewerDidAuthor: true, parent: "other" });
  const update = () => subIssue(cwd, url, task, "Title", "Task").run();
  await assert.rejects(update(), /sub-issue of/);
  real.parent = null; // the reply to its creation was lost
  hub.on = (args, go) => {
    if (!args.join(" ").includes("addSubIssue(")) return go();
    assert.match(args.join(" "), /replaceParent: false/); // someone may give it a parent since it was read
    return refused("already has a parent");
  };
  await assert.rejects(update(), /already has a parent/);
  assert.equal(real.title, "Old");
  hub.on = null;
  assert.equal(await update(), "real");
  assert.deepEqual([real.parent, real.title, real.body], [url, "Title", `Task\n\n${task}`]);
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
  assert.equal(await comment(cwd, url, ended, "report").run(), hub.written[4].url);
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
  assert.ok(Buffer.byteLength(record) <= 131_071 && Buffer.byteLength(record) > 131_071 - 3);
});
