// What a run writes on a program's issue: a milestone under it, within the number of sub-issues GitHub takes, and the
// 👀 on a comment it read.
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { vouchIssue } from "../support/records.mjs";
import { commands, records, refused } from "../support/runtime.mjs";

const { markRead } = await import("../../workflows/src/github/comments.mjs");
const { marker } = await import("../../workflows/src/github/gh.mjs");
const { digestOf } = await import("../../workflows/src/github/proven.mjs");
const { milestoneIssue } = await import("../../workflows/src/program/issue.mjs");
beforeEach(() => records.clear());

// A `gh` of a program's issue with `held` sub-issues, u1 the first, in a repository whose issue for milestone 1 is
// `found`. One reaction has an error and a comment changes during the same request.
const cwd = "/o/shop", fresh = "https://github.com/o/shop/issues/102";
let held, found;
const row = (id, body = "read") => ({ reaction: { content: "EYES" }, subject: { id, body } });
commands.gh = (args) => {
  const a = args.join(" ");
  if (a.includes("--json subIssues")) return { subIssues: { nodes: Array.from({ length: held }, (_, i) => ({ url: "u" + (i + 1) })) } };
  if (a.includes("issues(first:")) {
    const nodes = [{ viewerDidAuthor: true, url: found, title: "t", body: "<!-- t3 program abc m1 -->" }];
    return { data: { repository: { issues: { nodes, pageInfo: { hasNextPage: false } } } } };
  }
  if (a.startsWith("issue create")) return fresh;
  if (a.includes(`url=${fresh}`)) return { data: { resource: { url: fresh, title: "t", body: "", userContentEdits: { totalCount: 0 }, timelineItems: { filteredCount: 0, nodes: [] } } } };
  if (a.startsWith(`issue edit ${fresh}`)) return "";
  if (a.includes("--json parent")) return { parent: { url: "program" } };
  if (a.includes("id0=offline")) return refused("", "Bad Gateway");
  if (a.includes("addReaction")) return refused("", JSON.stringify({
    data: { r0: row("one"), r1: row("bad"), r2: row("race", "newer"), r3: row("two") },
    errors: [{ path: ["r1", "reaction"], message: "failed" }] }));
};
const made = (sub, n, at = "u1") => {
  [held, found] = [sub, at];
  vouchIssue(found, marker("program", "abc", "m1"));
  return milestoneIssue("run", cwd, "program", marker("program", "abc", "m" + n), "t", "").run();
};

test("a new milestone gets an issue only while the program's issue holds fewer sub-issues than GitHub takes", async () => {
  assert.equal(await made(99, 2), fresh);
  assert.equal(await made(100, 2), null);
});

test("a milestone planned again has its place under a full issue; one opened whose place was never given has none", async () => {
  assert.equal(await made(100, 1), "u1");
  assert.equal(await made(100, 1, "elsewhere"), null);
});

test("only the comments GitHub marked as they were read count and are recorded, and none of a request it refused", async () => {
  const digest = digestOf("read");
  const batch = ["one", "bad", "race", "two"].map((id) => ({ id, digest }));
  assert.equal(await markRead(cwd, batch).run(), 2);
  assert.equal(await markRead(cwd, [{ id: "offline", digest }]).run(), 0);
  assert.deepEqual([...records].filter(([key]) => key.startsWith("comment-reads/")), [["comment-reads/one", digest], ["comment-reads/two", digest]]);
});
