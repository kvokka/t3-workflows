// What a run reads of an issue's comments (lib/github.mjs), without T3 or GitHub: `node lib/github.test.mjs`.
import assert from "node:assert/strict";
import "./test-runtime.mjs";

const { completed, fresh, marker, mergeOrder } = await import("./github.mjs");

assert.deepEqual(mergeOrder(["web", "a", "b", "base"], [
  { provider: "a", consumers: ["b", "web"] },
  { provider: "b", consumers: ["a"] },
  { provider: "base", consumers: ["b"] },
]), ["root", "base", "a", "b", "web"]);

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
// A long one is cut, and says so and how to read it whole.
assert.match(read[1].body, /^x{4000}\n\n\(.* 4000 of its 9000 characters.*gh issue view 'https:\/\/github\.com\/o\/r\/issues\/1#issuecomment-5'/);
// The issues a program's pull request closes: merged milestones and their repositories' issues, nothing dropped or open.
const i = (url, stateReason, subs = []) => ({ url, stateReason, subIssues: { nodes: subs } });
assert.deepEqual(
  completed([
    i("m1", "COMPLETED", [i("m1-api", "COMPLETED"), i("m1-old", "NOT_PLANNED")]),
    i("m2", "NOT_PLANNED", [i("m2-api", "NOT_PLANNED")]),
    i("m3", null, [i("m3-api", null)]),
  ]),
  ["m1", "m1-api"],
);

// Pages and marker authors are checked as GitHub reports them.
const childProcess = (await import("node:child_process")).default;
const { syncBuiltinESMExports } = await import("node:module");
const { mock } = await import("node:test");
const { issueComments, unread, comment, abandon, foundIssue } = await import("./github.mjs");
const { readAsked } = await import("./commands.mjs");
let posted = 0;
let closed = [];
const old = { ...c("old", "<!-- t3 epic abc started abc -->"), viewerDidAuthor: true };
const forged = { ...c("forged", "<!-- t3 epic abc end -->"), viewerDidAuthor: false };
const pages = [[old, ...Array.from({ length: 99 }, (_, n) => c(n + 10, `message ${n}`))], [forged, c("last", "last")]];
mock.method(childProcess, "execFile", (file, args, options, done) => {
  assert.equal(file, "gh");
  const line = args.join(" ");
  if (line.startsWith("issue list")) {
    assert.ok(!args.includes("--search"), "a recent issue needs no search");
    return done(null, JSON.stringify(["fake", "real"].map((url) => ({ url, body: "<!-- t3 epic abc -->" }))), "");
  }
  if (line.includes("subIssues(first:")) {
    const nodes = ["fake", "real"].map((url) => ({ url, body: "<!-- t3 epic abc api -->", state: "OPEN", viewerDidAuthor: url === "real" }));
    return done(null, JSON.stringify({ data: { resource: { subIssues: { nodes } } } }), "");
  }
  if (line.includes("url title body viewerDidAuthor")) {
    const url = args.at(-1).slice(4);
    return done(null, JSON.stringify({ data: { resource: { url, body: "<!-- t3 epic abc -->", viewerDidAuthor: url === "real" } } }), "");
  }
  if (line.includes("comments(first:")) {
    const second = line.includes("cursor=next");
    return done(null, JSON.stringify({ data: { resource: { title: "Goal", body: "Goal body", viewerDidAuthor: false, comments: { nodes: pages[Number(second)], pageInfo: { hasNextPage: !second, endCursor: "next" } } } } }), "");
  }
  if (line.startsWith("issue comment")) return done(null, `posted-${++posted}`, "");
  if (line.startsWith("issue close")) return closed.push(args[2]), done(null, "", "");
  throw new Error(`unexpected gh ${line}`);
});
syncBuiltinESMExports();
assert.equal((await issueComments("/tmp/o/r", "issue").run()).comments.nodes.length, 102);
assert.equal((await readAsked("/tmp/o/r", "issue").run()).found.id, "abc");
const batch = await unread("/tmp/o/r", "issue").run();
assert.equal(batch.remaining, 81);
assert.deepEqual(batch.comments.map((x) => x.id), pages[0].slice(1, 21).map((x) => x.id));
assert.equal(await comment("/tmp/o/r", "issue", "<!-- t3 epic abc end -->", "report").run(), "posted-1");
assert.equal((await foundIssue("/tmp/o/r", "<!-- t3 epic abc -->").run()).url, "real");
assert.deepEqual(await abandon("/tmp/o/r", "issue", "<!-- t3 epic abc end -->", "<!-- t3 epic abc ", "end").run(), ["real"]);
assert.deepEqual(closed, ["real"]);
