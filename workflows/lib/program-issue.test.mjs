// What a run writes on a program's issue: a milestone under it (lib/program-issue.mjs) and the 👀 on a comment it read
// (`markRead` of lib/github.mjs), with a `gh` of the test's own, without T3 or GitHub: `node lib/program-issue.test.mjs`.
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

// The few pieces of Effect the modules run on: an effect is a function that gives a promise.
const effect = (run) => ({ run, *[Symbol.iterator]() { return yield this; } });
const drive = async (body) => {
  const it = body();
  let next = it.next();
  while (!next.done) next = await next.value.run().then((v) => it.next(v), (e) => it.throw(e));
  return next.value;
};
globalThis.Effect = {
  gen: (body) => effect(() => drive(body)),
  promise: (run) => effect(run),
  succeed: (value) => effect(async () => value),
  fail: (error) => effect(async () => { throw error; }),
  flatMap: (one, next) => effect(async () => next(await one.run()).run()),
  map: (one, f) => effect(async () => f(await one.run())),
};
globalThis.Schema = new Proxy(function () {}, { get: () => Schema, apply: () => Schema });
const { markRead } = await import("./github.mjs");
const { milestoneIssue } = await import("./program-issue.mjs");

const bin = mkdtempSync(join(tmpdir(), "program-issue-"));
try {
  // A `gh` of a program's issue with $HELD sub-issues, u1 the first, in a repository whose one issue marked `known` is
  // $FOUND; it refuses a reaction on the comment `bad`.
  writeFileSync(
    join(bin, "gh"),
    `#!/usr/bin/env node
const a = process.argv.slice(2).join(" ");
const out = (v) => console.log(typeof v === "string" ? v : JSON.stringify(v));
if (a.includes("--json subIssues")) out({ subIssues: { nodes: Array.from({ length: Number(process.env.HELD) }, (_, i) => ({ url: "u" + (i + 1) })) } });
else if (a.startsWith("issue list")) out([{ url: process.env.FOUND, title: "t", body: "known" }]);
else if (a.startsWith("issue create")) out("new");
else if (a.includes("--json parent")) out({ parent: { url: "program" } });
else if (a.includes("id=bad")) process.exit(1);
`,
  );
  chmodSync(join(bin, "gh"), 0o755);
  process.env.PATH = `${bin}${delimiter}${process.env.PATH}`;
  const made = (held, mark, found = "u1") => {
    Object.assign(process.env, { HELD: held, FOUND: found });
    return milestoneIssue(bin, "program", mark, "t", "").run();
  };
  assert.equal(await made(99, "unknown"), "new");
  assert.equal(await made(100, "unknown"), null);
  // A milestone planned again has its place there; one opened whose place was never given has none.
  assert.equal(await made(100, "known"), "u1");
  assert.equal(await made(100, "known", "elsewhere"), null);

  assert.equal(await markRead(bin, ["one", "bad", "two"]).run(), 2);
} finally {
  rmSync(bin, { recursive: true });
}
console.log("ok");
