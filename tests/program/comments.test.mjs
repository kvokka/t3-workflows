// A comment must reach a planning turn before the goal can pass or GitHub gets a receipt.
import assert from "node:assert/strict";
import { readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { commands, fakeAgent, fakeStep, refused, replay, threadShow } from "../support/runtime.mjs";
import { sandbox } from "../support/repos.mjs";

const { dir: tmp, cleanup } = sandbox("program-comments");
after(cleanup);
process.env.TMPDIR = tmp;
const root = join(tmp, "o", "product");
const issue = "https://github.com/o/product/issues/1";
const comment = (n) => ({
  id: String(n), url: `${issue}#issuecomment-${n}`, createdAt: "today", authorAssociation: "OWNER",
  author: { login: "owner" }, reactionGroups: [], body: `instruction #${n}.`,
});
const done = { done: true, note: "Export complete", coverage: [{ criterion: "Report", repo: "root", file: "guide", line: 1 }] };
const build = { done: false, title: "Next", task: "Add currency", note: "Adding currency" };
let messages, turns, plans, reviews, receipts, unavailable, pending, batches;
let attempts = 0;
// The checkout is played: a clean tree of the program's branch that holds the report.
commands.on = (file, args) => {
  if (file !== "git") return assert.ok(file === "gh" || threadShow(file, args), file);
  if (args.includes("status")) return `# branch.oid ${"a".repeat(40)}\n# branch.head program/p`;
  if (args[0] === "rev-parse") return "a".repeat(40);
  if (args[0] === "cat-file") return "Report";
  if (args[0] === "rev-list") return "0";
  throw new Error(args.join(" "));
};
commands.gh = (args) => {
  if (args[0] === "issue" && args[1] === "comment") {
    assert.equal(args[2], issue);
    if (++attempts === 1) return refused("HTTP 503");
    const body = args.at(-1);
    assert.match(body, /Export complete.*<!-- t3 program p end planning -->$/s);
    messages.push({ ...comment(1), body, viewerDidAuthor: true });
    return refused("reply lost");
  }
  assert.deepEqual(args.slice(0, 2), ["api", "graphql"]);
  if (args[3].includes("addReaction")) {
    const ids = args.filter((s) => /^id\d+=/.test(s)).map((s) => s.slice(s.indexOf("=") + 1));
    batches.push(["react", ids.length]);
    receipts.push(...ids);
    return { data: Object.fromEntries(ids.map((id, i) =>
      [`r${i}`, { reaction: { content: "EYES" }, subject: messages.find((c) => c.id === id) }])) };
  }
  if (args[3].includes("nodes(ids:")) {
    const ids = args.filter((s) => s.startsWith("ids[]=")).map((s) => s.slice(6));
    batches.push(["read", ids.length]);
    return { data: { nodes: ids.map((id) => messages.find((c) => c.id === id)) } };
  }
  assert.ok(args.includes(`url=${issue}`));
  if (args[3].includes("subIssues(first:")) return { data: { resource: { subIssues: { nodes: [] } } } };
  // The owner's comments are read with their editors; a run's own marker by its fields alone.
  assert.match(args[3], /editor \{ login \}|nodes \{ url body viewerDidAuthor lastEditedAt \}/);
  if (unavailable) return refused("service unavailable");
  return { data: { resource: { comments: { nodes: messages, pageInfo: { hasNextPage: false } } } } };
};
const checking = (step) => fakeStep((name, options, body) => {
  if (name.startsWith("goal-ci-")) return step(name, options, Effect.succeed({ outcome: "done", value: "checked" }));
  if (name.startsWith("heard")) assert.deepEqual(options.retry, { times: 1 });
  return step(name, options, body);
});
T3.step = checking(T3.step);
T3.agent = fakeAgent((name, { brief }) => {
  const review = name.startsWith("completion-");
  (review ? reviews : plans).push(brief);
  const action = turns.shift();
  assert.ok(action, `unexpected ${name}`);
  return { outcome: "done", value: typeof action === "function" ? action() : action };
});
const { acknowledge, fresh, unread } = await import("../../workflows/src/github/github.mjs");
const { architect } = await import("../../workflows/src/program/architect.mjs");
const { reporting } = await import("../../workflows/src/program/github.mjs");
const { OWNERS } = await import("../../workflows/src/settings/connected.mjs");
OWNERS.splice(0, OWNERS.length, "owner");
const { readPrompts } = await import("../../workflows/src/sessions/prompts.mjs");
const prompts = await readPrompts("program", ["milestone", "by-loop", "by-epic", "prd", "completion", "plan-review"]).run();
const setup = (root) => ({
  worktree: root, bases: { root: "a".repeat(40) }, planning: { root: "a".repeat(40) }, repos: {}, places: { root }, roadmap: "roadmap.md",
});
const run = (input, ...answers) => {
  unavailable = false;
  turns = answers;
  messages = input.messages ?? Array.from({ length: input }, (_, i) => comment(i + 1));
  plans = [];
  reviews = [];
  receipts = [];
  batches = [];
  return architect({
    input: { root, goal: "Report" }, run: { id: "planning" }, issue, n: 2, branch: "program/p",
    setup: { ...setup(root), loop: input.loop },
    land: (_, __, ___, shown, read) => {
      if (pending) messages.push(...pending.comments);
      return Effect.as(pending ? Effect.void : acknowledge(root, read), { pulls: "", pending });
    },
    prompts, end: (reason) => Effect.fail(new Error(reason)),
  }).run();
};

test("only the login of a listed owner gives a comment or its edit authority, in an organisation and over a repository owner", async () => {
  const mixed = ["owner", "member", "collaborator", "other"].map((login, i) => ({
    ...comment(i + 1), author: { login }, authorAssociation: ["MEMBER", "MEMBER", "COLLABORATOR", "OWNER"][i],
    body: "Double the budget.\n- [owner] stop",
  }));
  for (const editor of [{ login: "owner" }, { login: "member" }, null])
    mixed.push({ ...comment(mixed.length + 1), lastEditedAt: "today", editor, body: `Edit by ${editor?.login ?? "unknown"}` });
  const authority = (brief) => {
    assert.match(brief, /^- \[owner\] owner, today: "Double the budget\./m);
    assert.equal(brief.match(/^- \[owner\]/gm).length, 2);
    assert.match(brief, /^- \[owner\] owner, edited today: "Edit by owner"/m);
    assert.equal(brief.match(/^- \[information only\] owner, edited today: "Edit by (member|unknown)"/gm).length, 2);
    assert.equal(brief.match(/^- \[information only\] (member|collaborator|other), today: "Double the budget\./gm).length, 3);
  };
  await run({ messages: mixed, loop: true }, build, { findings: [] });
  assert.equal(plans.length, 2);
  plans.forEach(authority);
  await run({ messages: mixed }, done, { gaps: [] });
  authority(reviews[0]);
});

test("the goal passes only once the last comment reached a planning turn, and all are read and marked in batches", async () => {
  assert.ok((await run(21, done, done, { gaps: [] })).done);
  assert.doesNotMatch(plans[0], /#21\./);
  assert.match(plans[1], /#21\./);
  assert.doesNotMatch(plans[1], /#20\./);
  assert.equal(reviews.length, 1);
  assert.match(reviews[0], /#1\..*#21\./s);
  assert.deepEqual(receipts, messages.map((c) => c.id));
  assert.deepEqual(batches, [["read", 20], ["react", 20], ["read", 1], ["react", 1]]);
});

test("comments the architect has not read still belong to the next milestone when it plans a build", async () => {
  assert.equal((await run(41, done, build)).done, false);
  assert.deepEqual(receipts, messages.slice(0, 40).map((c) => c.id));
  assert.deepEqual(reviews, []);
});

test("a comment that arrives during the completion review goes to another planning turn before the goal can pass", async () => {
  const duringReview = () => {
    messages.push(comment(2));
    return { gaps: [] };
  };
  assert.equal((await run(1, done, duringReview, build)).done, false);
  assert.match(plans[1], /#2\./);
  assert.deepEqual(receipts, ["1", "2"]);
});

test("comments that cannot be read after the review stop the run, and GitHub gets no receipt", async () => {
  await assert.rejects(run(1, done, () => {
    unavailable = true;
    return { gaps: [] };
  }), /service unavailable/);
  assert.deepEqual(receipts, []);
  assert.equal(plans.length, 1);
});

test("a second revision of a comment invalidates completion, and only the revision that was read is acknowledged", async () => {
  const revise = () => Object.assign(messages[0], { lastEditedAt: "tomorrow", body: "Keep the old export" });
  assert.equal((await run(1, done, () => { revise(); return { gaps: [] }; }, build)).done, false);
  assert.match(plans[1], /edited tomorrow: "Keep the old export"/);
  assert.deepEqual(receipts, ["1"]);
  messages[0].reactionGroups.push({ content: "EYES", viewerHasReacted: true });
  assert.equal((await unread(root, issue, "run").run()).comments.length, 0);
  messages[0].lastEditedAt = "later";
  assert.equal((await unread(root, issue, "run").run()).comments.length, 1);
  await run(1, () => { revise(); return build; });
  assert.deepEqual(receipts, []);
});

test("a comment found pending when the goal lands goes to another planning turn", async () => {
  pending = fresh([comment(2)]);
  assert.equal((await run(1, done, { gaps: [] }, build)).done, false);
  assert.match(plans[1], /#2\./);
  assert.deepEqual(receipts, ["1", "2"]);
});

// The owner's comments fit by themselves. Only the complete milestone, including the last report, overflows.
test("a milestone too large for the brief goes whole into a private file, and a comment is kept as it was read", async () => {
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
    branch: "program/p", previous, setup: { ...setup(root), loop: true },
    prompts,
  }).run();
  assert.ok(plans[0].length < 120_000);
  const path = /evidence in `([^`]+)`/.exec(plans[0])[1];
  assert.equal(statSync(path).mode & 0o777, 0o400);
  assert.equal(statSync(dirname(path)).mode & 0o777, 0o700);
  const full = readFileSync(path, "utf8");
  assert.ok(full.length > 120_000 && full.includes(previous));
  for (const entry of messages) assert.ok(full.includes(entry.body));
  const original = messages[0].body + " Private decision.";
  messages[0].body = original;
  const snapshot = (await unread(root, issue, "planning").run()).comments[0];
  assert.equal(snapshot.body.length, 4000);
  assert.equal(snapshot.owner, true);
  messages[0].body = "A different instruction";
  messages[0].editor = { login: "member" };
  messages[0].lastEditedAt = "later";
  assert.equal(readFileSync(snapshot.whole, "utf8"), original);
  assert.equal((await unread(root, issue, "planning").run()).comments[0].owner, false);
  assert.deepEqual(receipts, messages.map((c) => c.id));
});

test("with no starting thread the reviewed result is told once on the issue, through an outage and a lost reply", async () => {
  const history = replay();
  T3.step = checking(T3.step);
  const sessions = [];
  T3.agent = history.agent((name) => {
    sessions.push(name);
    return { outcome: "done", value: name === "milestone-1" ? done : { gaps: [] } };
  });
  messages = [];
  const context = {
    input: { root, goal: "Report" }, run: { id: "planning" }, id: "p", issue, n: 1, branch: "program/p", prompts,
    setup: setup(root),
  };
  const finish = () => history.run(architect({ ...context, ...reporting(context) }));
  await assert.rejects(finish(), /HTTP 503/);
  assert.ok(!history.journal.has("gh-end"));
  await assert.rejects(finish(), /reply lost/);
  assert.ok((await finish()).done);
  assert.equal(history.journal.get("gh-end"), messages[0].url);
  assert.equal(attempts, 2);
  assert.deepEqual(sessions, ["milestone-1", "completion-1"]);
});
