// What a run writes on a program's issue: a milestone under it (lib/program-issue.mjs) and the 👀 on a comment it read
// (`markRead` of lib/github.mjs), with a `gh` of the test's own, without T3 or GitHub: `node lib/program-issue.test.mjs`.
import assert from "node:assert/strict";
import { test } from "node:test";
import { commands, records, refused } from "../support/runtime.mjs";

const { markRead, marker } = await import("../../workflows/src/github/github.mjs");
const { milestoneIssue } = await import("../../workflows/src/program/issue.mjs");

// A `gh` of a program's issue with `held` sub-issues, u1 the first, in a repository whose issue for milestone 1 is
// `found`. One reaction has an error and a comment changes during the same request.
const cwd = "/tmp/o/shop";
let held, found;
const row = (id, lastEditedAt = "read") => ({ reaction: { content: "EYES" }, subject: { id, lastEditedAt } });
commands.gh = (args) => {
  const a = args.join(" ");
  if (a.includes("--json subIssues")) return { subIssues: { nodes: Array.from({ length: held }, (_, i) => ({ url: "u" + (i + 1) })) } };
  if (a.startsWith("issue list")) return [{ url: found, title: "t", body: "<!-- t3 program abc m1 -->" }];
  if (a.includes("viewerDidAuthor")) return { data: { resource: { viewerDidAuthor: true, url: found, title: "t", body: "<!-- t3 program abc m1 -->" } } };
  if (a.startsWith("issue create")) return "new";
  if (a.includes("--json parent")) return { parent: { url: "program" } };
  if (a.includes("id0=offline")) return refused("", "Bad Gateway");
  if (a.includes("addReaction")) return refused("", JSON.stringify({
    data: { r0: row("one"), r1: row("bad"), r2: row("race", "newer"), r3: row("two") },
    errors: [{ path: ["r1", "reaction"], message: "failed" }] }));
};
const made = (sub, n, at = "u1") => {
  [held, found] = [sub, at];
  return milestoneIssue(cwd, "program", marker("program", "abc", "m" + n), "t", "").run();
};

test("a new milestone gets an issue only while the program's issue holds fewer sub-issues than GitHub takes", async () => {
  assert.equal(await made(99, 2), "new");
  assert.equal(await made(100, 2), null);
});

test("a milestone planned again has its place under a full issue; one opened whose place was never given has none", async () => {
  assert.equal(await made(100, 1), "u1");
  assert.equal(await made(100, 1, "elsewhere"), null);
});

test("only the comments GitHub marked as they were read count and are recorded, and none of a request it refused", async () => {
  const batch = ["one", "bad", "race", "two"].map((id) => ({ id, lastEditedAt: "read" }));
  assert.equal(await markRead(cwd, batch).run(), 2);
  assert.equal(await markRead(cwd, [{ id: "offline", lastEditedAt: "read" }]).run(), 0);
  assert.deepEqual([...records], [["comment-edits/one", "read"], ["comment-edits/two", "read"]]);
});
