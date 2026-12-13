// What a run writes on a program's issue: a milestone under it (lib/program-issue.mjs) and the 👀 on a comment it read
// (`markRead` of lib/github.mjs), with a `gh` of the test's own, without T3 or GitHub: `node lib/program-issue.test.mjs`.
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { records } from "./test-runtime.mjs";

const { markRead, marker } = await import("./github.mjs");
const { milestoneIssue } = await import("./program-issue.mjs");

const bin = mkdtempSync(join(tmpdir(), "program-issue-"));
try {
  // A `gh` of a program's issue with $HELD sub-issues, u1 the first, in a repository whose issue for milestone 1 is
  // $FOUND. One reaction has an error and a comment changes during the same request.
  writeFileSync(
    join(bin, "gh"),
    `#!/usr/bin/env node
const a = process.argv.slice(2).join(" ");
const out = (v) => console.log(typeof v === "string" ? v : JSON.stringify(v));
if (a.includes("--json subIssues")) out({ subIssues: { nodes: Array.from({ length: Number(process.env.HELD) }, (_, i) => ({ url: "u" + (i + 1) })) } });
else if (a.startsWith("issue list")) out([{ url: process.env.FOUND, title: "t", body: "<!-- t3 program abc m1 -->" }]);
else if (a.includes("viewerDidAuthor")) out({ data: { resource: { viewerDidAuthor: true, url: process.env.FOUND, title: "t", body: "<!-- t3 program abc m1 -->" } } });
else if (a.startsWith("issue create")) out("new");
else if (a.includes("--json parent")) out({ parent: { url: "program" } });
else if (a.includes("id0=offline")) { out("Bad Gateway"); process.exitCode = 1; }
else if (a.includes("addReaction")) {
  const row = (id, lastEditedAt = "read") => ({ reaction: { content: "EYES" }, subject: { id, lastEditedAt } });
  out({ data: { r0: row("one"), r1: row("bad"), r2: row("race", "newer"), r3: row("two") },
    errors: [{ path: ["r1", "reaction"], message: "failed" }] });
  process.exitCode = 1;
}
`,
  );
  chmodSync(join(bin, "gh"), 0o755);
  process.env.PATH = `${bin}${delimiter}${process.env.PATH}`;
  const made = (held, n, found = "u1") => {
    Object.assign(process.env, { HELD: held, FOUND: found });
    return milestoneIssue(bin, "program", marker("program", "abc", "m" + n), "t", "").run();
  };
  assert.equal(await made(99, 2), "new");
  assert.equal(await made(100, 2), null);
  // A milestone planned again has its place there; one opened whose place was never given has none.
  assert.equal(await made(100, 1), "u1");
  assert.equal(await made(100, 1, "elsewhere"), null);

  const batch = ["one", "bad", "race", "two"].map((id) => ({ id, lastEditedAt: "read" }));
  assert.equal(await markRead(bin, batch).run(), 2);
  assert.equal(await markRead(bin, [{ id: "offline", lastEditedAt: "read" }]).run(), 0);
  assert.deepEqual([...records], [["comment-edits/one", "read"], ["comment-edits/two", "read"]]);
} finally {
  rmSync(bin, { recursive: true });
}
console.log("ok");
