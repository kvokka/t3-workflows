// A comment must reach a planning turn before the goal can pass or GitHub gets a receipt.
import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { syncBuiltinESMExports } from "node:module";
import { mock } from "node:test";
import { threadShow, fakeAgent, fakeStep } from "./test-runtime.mjs";

const issue = "https://github.com/o/product/issues/1";
const comment = (n) => ({
  id: String(n), url: `${issue}#issuecomment-${n}`, createdAt: "today", authorAssociation: "OWNER",
  author: { login: "owner" }, reactionGroups: [], body: `instruction #${n}.`,
});
const done = { done: true, note: "Export complete", coverage: [{ criterion: "Report", repo: "root", file: "guide", line: 1 }] };
const build = { done: false, title: "Next", task: "Add currency", note: "Adding currency" };
let messages, turns, plans, reviews, receipts, unavailable, pending, batches;
const { execFile } = childProcess;
mock.method(childProcess, "execFile", (file, args, options, callback) => {
  if (threadShow(file, args)) return execFile(file, args, options, callback);
  if (file === "git") {
    if (args[0] === "rev-parse") return callback(null, "a".repeat(40), "");
    if (args[0] === "cat-file") return callback(null, "Report", "");
    throw new Error(args.join(" "));
  }
  assert.equal(file, "gh");
  assert.deepEqual(args.slice(0, 2), ["api", "graphql"]);
  if (args[3].includes("addReaction")) {
    const ids = args.filter((s) => /^id\d+=/.test(s)).map((s) => s.slice(s.indexOf("=") + 1));
    batches.push(["react", ids.length]);
    receipts.push(...ids);
    const data = Object.fromEntries(ids.map((id, i) =>
      [`r${i}`, { reaction: { content: "EYES" }, subject: messages.find((c) => c.id === id) }]));
    return callback(null, JSON.stringify({ data }), "");
  }
  if (args[3].includes("nodes(ids:")) {
    const ids = args.filter((s) => s.startsWith("ids[]=")).map((s) => s.slice(6));
    batches.push(["read", ids.length]);
    const nodes = ids.map((id) => messages.find((c) => c.id === id));
    return callback(null, JSON.stringify({ data: { nodes } }), "");
  }
  assert.ok(args.includes(`url=${issue}`));
  if (unavailable) return callback({ code: 1 }, "", "service unavailable");
  const comments = { nodes: messages, pageInfo: { hasNextPage: false } };
  callback(null, JSON.stringify({ data: { resource: { comments } } }), "");
});
syncBuiltinESMExports();
const step = T3.step;
T3.step = fakeStep((name, options, body) => {
  if (name.startsWith("goal-ci-")) return Effect.succeed({ outcome: "done", value: "checked" });
  if (name.startsWith("heard")) assert.deepEqual(options.retry, { times: 1 });
  return step(name, options, body);
});
T3.agent = fakeAgent((name, { brief }) => {
  const review = name.startsWith("completion-");
  (review ? reviews : plans).push(brief);
  const action = turns.shift();
  assert.ok(action, `unexpected ${name}`);
  return { outcome: "done", value: typeof action === "function" ? action() : action };
});
const { acknowledge } = await import("./github.mjs");
const { architect } = await import("./program-architect.mjs");
const run = (count, ...answers) => {
  unavailable = false;
  turns = answers;
  messages = Array.from({ length: count }, (_, i) => comment(i + 1));
  plans = [];
  reviews = [];
  receipts = [];
  batches = [];
  const root = "/tmp/o/product";
  return architect({
    input: { root, goal: "Report" }, run: { id: "planning" }, issue, n: 2, branch: "program/p",
    setup: { worktree: root, bases: { root: "a".repeat(40) }, repos: {}, places: { root } },
    land: (_, __, ___, shown, read) => {
      if (pending) messages.push(...pending.comments);
      return Effect.as(pending ? Effect.void : acknowledge(root, read), { pulls: "", pending });
    },
    prompts: { milestone: "{{said}}", completion: "{{comments}}" }, end: (reason) => Effect.fail(new Error(reason)),
  }).run();
};

assert.ok((await run(21, done, done, { gaps: [] })).done);
assert.doesNotMatch(plans[0], /#21\./);
assert.match(plans[1], /#21\./);
assert.doesNotMatch(plans[1], /#20\./);
assert.equal(reviews.length, 1);
assert.match(reviews[0], /#1\..*#21\./s);
assert.deepEqual(receipts, messages.map((c) => c.id));
assert.deepEqual(batches, [["read", 20], ["react", 20], ["read", 1], ["react", 1]]);

// Remaining messages still belong to the next milestone when the architect plans a build.
assert.equal((await run(41, done, build)).done, false);
assert.deepEqual(receipts, messages.slice(0, 40).map((c) => c.id));
assert.deepEqual(reviews, []);

const duringReview = () => {
  messages.push(comment(2));
  return { gaps: [] };
};
assert.equal((await run(1, done, duringReview, build)).done, false);
assert.match(plans[1], /#2\./);
assert.deepEqual(receipts, ["1", "2"]);

await assert.rejects(run(1, done, () => {
  unavailable = true;
  return { gaps: [] };
}), /service unavailable/);
assert.deepEqual(receipts, []);
assert.equal(plans.length, 1);

// A second revision of the same comment invalidates completion. Only the last one is acknowledged.
const revise = () => Object.assign(messages[0], { lastEditedAt: "tomorrow", body: "Keep the old export" });
assert.equal((await run(1, done, () => { revise(); return { gaps: [] }; }, build)).done, false);
assert.match(plans[1], /edited tomorrow: Keep the old export/);
assert.deepEqual(receipts, ["1"]);
const { unread } = await import("./github.mjs");
messages[0].reactionGroups.push({ content: "EYES", viewerHasReacted: true });
assert.equal((await unread("/tmp/o/product", issue).run()).comments.length, 0);
messages[0].lastEditedAt = "later";
assert.equal((await unread("/tmp/o/product", issue).run()).comments.length, 1);
await run(1, () => { revise(); return build; });
assert.deepEqual(receipts, []);

pending = { comments: [comment(2)], remaining: 0 };
assert.equal((await run(1, done, { gaps: [] }, build)).done, false);
assert.match(plans[1], /#2\./);
assert.deepEqual(receipts, ["1", "2"]);

// The owner's comments fit by themselves. Only the complete milestone, including the last report, overflows.
const { readPrompts } = await import("./shell.mjs");
const tmp = mkdtempSync(join(tmpdir(), "program-comments-"));
const previousTemp = process.env.TMPDIR;
process.env.HOME = process.env.TMPDIR = tmp;
try {
  const root = join(tmp, "o", "product");
  messages = Array.from({ length: 20 }, (_, i) => {
    const entry = comment(i + 1);
    return { ...entry, body: entry.body.padEnd(4000, "x") };
  });
  turns = [build];
  plans = [];
  receipts = [];
  batches = [];
  const previous = "Report".padEnd(24_000, "r");
  await architect({
    input: { root, goal: "PRD.md", epic: { planReviewers: [] } }, run: { id: "planning" }, issue, n: 2,
    branch: "program/p", previous, setup: { loop: true, worktree: root, roadmap: "roadmap.md", repos: {}, places: { root } },
    prompts: await readPrompts(new URL("../program/", import.meta.url), ["milestone", "prd", "by-loop"]).run(),
  }).run();
  assert.ok(plans[0].length < 120_000);
  const path = /evidence in `([^`]+)`/.exec(plans[0])[1];
  assert.equal(statSync(path).mode & 0o777, 0o400);
  assert.equal(statSync(dirname(path)).mode & 0o777, 0o700);
  const full = readFileSync(path, "utf8");
  assert.ok(full.length > 120_000 && full.includes(previous));
  for (const entry of messages) assert.ok(full.includes(entry.body));
  assert.deepEqual(receipts, messages.map((c) => c.id));
} finally {
  if (previousTemp === undefined) delete process.env.TMPDIR;
  else process.env.TMPDIR = previousTemp;
  rmSync(tmp, { recursive: true, force: true });
}
