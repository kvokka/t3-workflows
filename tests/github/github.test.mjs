// What a run reads of an issue's comments (lib/github.mjs), without T3 or GitHub: `node lib/github.test.mjs`.
import assert from "node:assert/strict";
import { test } from "node:test";
import { commands, refused } from "../support/runtime.mjs";

const { fresh, marker, mergeOrder } = await import("../../workflows/src/github/github.mjs");
const { BODY_LIMIT, issueComments, unread, comment, abandon, foundIssue, marked, pullRequest, sign, subIssue } = await import("../../workflows/src/github/github.mjs");
const { readAsked } = await import("../../workflows/src/commands/commands.mjs");
const { epicsIn } = await import("../../workflows/src/program/told.mjs");

const c = (id, body, authorAssociation = "MEMBER", seen = false) => ({
  id,
  url: `https://github.com/o/r/issues/1#issuecomment-${id}`,
  body,
  viewerDidAuthor: id === 2,
  authorAssociation,
  createdAt: `2026-01-0${id}`,
  author: { login: "owner" },
  reactionGroups: [
    { content: "THUMBS_UP", viewerHasReacted: true },
    { content: "EYES", viewerHasReacted: seen },
  ],
});
const task = marker("epic", "abc", "api");
const quoted = `${task}\n\n${marker("epic", "def", "web")}\r\n`;
let parent = { url: "other" };
let changedParent = false;
const edits = [];
let posted = 0;
let closed = [];
let light; // whether the last read of the comments left out all but the marker's fields
let held = {}; // the type and the status the issue has
const signed = [];
const old = { ...c("old", "<!-- t3 epic abc started abc -->"), viewerDidAuthor: true };
const end = marker("epic", "abc", "end", "cancelled");
const forged = { ...c("forged", end), viewerDidAuthor: false };
const pages = [[old, ...Array.from({ length: 99 }, (_, n) => c(n + 10, `message ${n}`))], [forged, c("last", "last")]];
commands.gh = (args) => {
  const line = args.join(" ");
  if (line.startsWith("issue list")) {
    assert.ok(!args.includes("--search"), "a recent issue needs no search");
    return ["quote", "changed", "fake", "real"].map((url) => ({ url, body: url === "quote" ? quoted : task }));
  }
  if (line.includes("subIssues(first:")) {
    const nodes = [task, quoted, `> ${task}`, marker("epic", "abc", "end", "passed"), marker("epic", "abcd", "web"), task]
      .map((body, i) => ({ url: i ? `other-${i}` : "real", body, state: "OPEN", viewerDidAuthor: i !== 5 }));
    return { data: { resource: { subIssues: { nodes } } } };
  }
  if (line.includes("url title body viewerDidAuthor")) {
    const url = args.at(-1).slice(4);
    assert.notEqual(url, "quote");
    return { data: { resource: { url, body: url === "changed" ? quoted : task, viewerDidAuthor: url !== "fake" } } };
  }
  if (line === "issue view real --json parent,id") return { id: "child", parent };
  if (line === "issue view issue --json id") return '{"id":"owner"}';
  if (line.includes("addSubIssue(")) {
    assert.match(line, /replaceParent: false/);
    assert.deepEqual(args.slice(-4), ["-f", "parent=owner", "-f", "child=child"]);
    if (changedParent) return refused("already has a parent");
    parent = { url: "issue" };
    return '{"data":{"addSubIssue":{"issue":{"id":"owner"}}}}';
  }
  if (line.startsWith("issue edit real ")) return edits.push(args.slice(3)), "";
  if (line.includes("planningStatuses")) {
    const resource = { id: "i", issueType: held.type ? { name: held.type } : null, status: held.status ? { id: held.status } : null,
      repository: { planningStatuses: { nodes: [{ id: "doing", name: "In progress" }] } } };
    return { data: { resource } };
  }
  if (line === "issue edit issue --type Task" || line.includes("setIssueStatus")) return signed.push(args[1]), "{}";
  if (line.includes("comments(first:")) {
    light = !/reactionGroups|author|createdAt|title/.test(line);
    const second = line.includes("cursor=next");
    return { data: { resource: { title: "Goal", body: "Goal body", viewerDidAuthor: false, comments: { nodes: pages[Number(second)], pageInfo: { hasNextPage: !second, endCursor: "next" } } } } };
  }
  if (line.startsWith("issue comment")) return `posted-${++posted}`;
  if (line.startsWith("issue close")) return closed.push(args[2]), "";
  if (line.includes("pullRequests(")) {
    const repository = { id: "r", url: "https://github.com/o/r", defaultBranchRef: { name: "main" }, pullRequests: { nodes: [] } };
    return [{ data: { repository } }];
  }
  if (line.startsWith("pr create")) return args.at(-1); // the body in place of the address, to measure it
  throw new Error(`unexpected gh ${line}`);
};

test("repositories merge with a provider before its consumers, and those of a cycle in the order listed", () => {
  assert.deepEqual(mergeOrder(["root", "web", "a", "b", "base"], [
    { provider: "a", consumers: ["b", "web"] },
    { provider: "b", consumers: ["a"] },
    { provider: "base", consumers: ["b"] },
  ]), ["root", "base", "a", "b", "web"]);
});

test("of an issue's comments a run reads the owner's new ones: none it has seen, its own report, a passer-by's or a command", () => {
  const { comments: read } = fresh(
    [
      c(1, "read by an earlier run", "MEMBER", true),
      c(2, `a run's own report\n\n${marker("program", "abc", "m1", "report")}`),
      c(3, "a passer-by", "NONE"),
      c(4, " new, from the owner "),
      c(5, "x".repeat(9000), "OWNER"),
      c(6, "/t3 stop"), // a command to the workflows
    ],
  );
  assert.deepEqual(read.map((r) => r.id), [4, 5]);
  assert.equal(read[0].body, "new, from the owner");
});

test("a marker is the last line of a comment: quoted or inside a sentence it marks nothing", () => {
  assert.deepEqual(epicsIn([quoted, `> ${task}`, marker("epic", "abc-suffix", "api")]), ["def"]);
  assert.equal(fresh([c(2, `See ${task} for details`)]).comments.length, 1);
});

test("pages and marker authors are checked as GitHub reports them, and a run gets its unread comments a batch at a time", async () => {
  assert.equal((await issueComments("/tmp/o/r", "issue").run()).comments.nodes.length, 102);
  assert.equal((await readAsked("/tmp/o/r", "issue").run()).found.id, "abc");
  const batch = await unread("/tmp/o/r", "issue", "run").run();
  assert.equal(batch.remaining, 81);
  assert.deepEqual(batch.comments.map((x) => x.id), pages[0].slice(1, 21).map((x) => x.id));
  assert.equal(light, false);
});

test("a marker is posted unless the run's own is on the issue, which a forged one is not, and is looked up by its own fields alone", async () => {
  assert.equal(await comment("/tmp/o/r", "issue", end, "report").run(), "posted-1");
  assert.equal(await comment("/tmp/o/r", "issue", old.body, "again").run(), old.url);
  assert.deepEqual([light, posted], [true, 1]);
});

test("an issue is given only the type and the status it lacks", async () => {
  const signs = { type: "Task", status: "In progress" };
  await sign("/tmp/o/r", "issue", signs).run();
  held = { type: "Task", status: "doing" };
  await sign("/tmp/o/r", "issue", signs).run();
  assert.deepEqual(signed, ["edit", "graphql"]);
});

test("a task's issue is the one whose own body still ends in its marker, and abandoning an epic closes only such issues", async () => {
  assert.equal((await foundIssue("/tmp/o/r", task).run()).url, "real");
  assert.deepEqual(await abandon("/tmp/o/r", "issue", end, "abc", "end").run(), ["real"]);
  assert.deepEqual(closed, ["real"]);
});

test("a task's issue under another parent is refused, and one a lost reply left unattached is attached before it is edited", async () => {
  const update = () => subIssue("/tmp/o/r", "issue", task, "Title", "Task").run();
  await assert.rejects(update(), /sub-issue of issue/);
  assert.deepEqual(edits, []);
  parent = null; // A lost reply to creation left the task unattached.
  changedParent = true;
  await assert.rejects(update(), /already has a parent/);
  assert.deepEqual(edits, []);
  changedParent = false;
  assert.equal(await update(), "real");
  assert.equal(parent.url, "issue");
  assert.deepEqual(edits, [["--title", "Title", "--body", `Task\n\n${task}`]]);
});

test("a quoted or edited marker neither starts nor ends an epic, so its end is still posted", async () => {
  pages[1].push(c(2, "> <!-- t3 epic def started def -->"), c(2, "> <!-- t3 epic abc end passed -->"),
    { ...c(2, marker("epic", "def", "started", "def")), lastEditedAt: "later" });
  const asked = await readAsked("/tmp/o/r", "issue").run();
  assert.deepEqual([asked.found.id, asked.epics, asked.outcome], ["abc", ["abc"], null]);
  const expected = `posted-${posted + 1}`;
  assert.equal(await comment("/tmp/o/r", "issue", marker("epic", "abc", "end", "passed"), "report").run(), expected);
});

test("a body is cut on a whole character within both gh's limit for one argument and GitHub's count of characters", async () => {
  // One argument of gh holds 131071 bytes and GitHub counts characters. A cut ends on a whole character within both.
  const sent = (body) => pullRequest("/tmp/o/r", "work", "head", { title: "Work", body: () => body }).run();
  const wide = await sent("😀漢".repeat(BODY_LIMIT));
  assert.match(wide, /^(😀漢)+$/u);
  assert.ok(Buffer.byteLength(wide) <= 131_071 && Buffer.byteLength(wide) > 131_071 - 7);
  const split = await sent("a" + "😀".repeat(BODY_LIMIT));
  assert.ok(split.isWellFormed() && split.length === BODY_LIMIT - 1);
  const record = marked("漢".repeat(BODY_LIMIT), task);
  assert.match(record, /^漢+… \[text shortened\]\n\n<!--/);
  assert.ok(Buffer.byteLength(record) <= 131_071 && Buffer.byteLength(record) > 131_071 - 3);
});
