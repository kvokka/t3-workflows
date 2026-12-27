// Somebody closes the issue of an epic, which ends it: before its plan, before each wave of its loops and before its end. The epic publishes
// nothing after that.
import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fakeGitHub } from "../support/github.mjs";
import { wordKey } from "../support/records.mjs";
import { GATE, mapOf, sandbox } from "../support/repos.mjs";
import { beforeStep, fakeStart, git, records, refused, replay } from "../support/runtime.mjs";

Object.assign(T3, { stop: (reason) => Effect.fail(new Error(reason)), subject: () => Effect.void });
const { default: epic } = await import("../../workflows/epic.mjs");
const { tree } = await import("../../workflows/src/git/tree.mjs");

const url = "https://github.com/o/platform";
const issue = `${url}/issues/1`;

// An epic with a task for its platform alone, whose issue somebody closes during the session, the loop or the question `when`. `go()`: how its run ends or
// pauses, also once more.
const stage = (t, when, { question = "", choice = "more", reviewers } = {}) => {
  const { repo, cleanup } = sandbox("epic-closed");
  t.after(cleanup);
  records.clear();
  const platform = repo("platform", { files: { "t3.json": GATE, "engineering/platform.toml": mapOf("api") }, origin: true });
  repo("api", { files: { "t3.json": GATE }, origin: true });
  const hub = fakeGitHub(url);
  hub.issue(issue, { title: "Build" });
  const { agent, run } = replay();
  const did = []; // its sessions, without the scouts, its loop and its question
  const runs = [];
  let scouts = 0;
  const at = (name) => {
    if (!name.startsWith("scout-")) did.push(name);
    if (name.startsWith("scout-") && ++scouts === 2) name = "last scout"; // both run at once
    if (name === when) hub.issues.get(issue).state = "CLOSED";
  };
  if (when === "start") hub.issues.get(issue).state = "CLOSED";
  T3.agent = agent((name) => {
    at(name);
    if (name.startsWith("scout-")) return { outcome: "done", value: { involved: true, digest: name } };
    if (name.includes("-review-")) return { outcome: "done", value: { findings: [{ weight: "blocking", text: "No totals" }] } };
    if (question && name === "plan-1") return { outcome: "done", value: { title: "Build", shared: "", criteria: [], seams: [], repos: [], question } };
    return { outcome: "done", value: name === "summary" ? { done: "built", owner: [], details: "" }
      : { title: "Build", shared: "", criteria: ["built"], seams: [], repos: [{ repo: "platform", task: "build", done: "works" }] } };
  });
  T3.ask = () => Effect.sync(() => (at("question"), { value: { choice: did.filter((name) => name === "question").length > 1 ? "stop" : choice } }));
  T3.runs = () => Effect.succeed(runs);
  T3.start = fakeStart(async (_, { worktree, parent }, { key }) => {
    at("loop");
    git(worktree, "commit", "--allow-empty", "-qm", "built");
    const left = await tree(worktree).run();
    records.set(wordKey(worktree, "epic/closed"), { run: "loop", at: left });
    records.set("run-results/loop", { disposition: when === "question" ? "stopped" : "passed", outcome: "checked", head: left.head, branch: "epic/closed", worktree, score: 9, summary: "built", left });
    assert.equal(parent.epic.repo, "platform");
    runs.push({ id: "loop", workflow: "review-loop", key, title: "Build", status: "completed", endedAt: "now" });
    return { runId: "loop" };
  });
  const e = { did, hub, platform, close: () => { hub.issues.get(issue).state = "CLOSED"; } };
  e.go = async () => {
    e.said = await run(epic.body({ project: platform, issue, ...(!reviewers && { planReviewers: [] }) }, { id: "closed" })).then((value) => value.outcome, ({ message }) => message);
    Object.assign(e, { pushed: git(`${platform}.git`, "branch", "--format=%(refname:short)"), told: hub.issues.get(issue).comments.at(-1).body });
    return e.said;
  };
  return e;
};
const closedAt = async (...args) => {
  const e = stage(...args);
  await e.go();
  return e;
};
const ENDS = /somebody closed \S+\/issues\/1, which ends the epic\. Open it again, then use \/t3 resume to go on/;

for (const [when, did] of [["start", []], ["plan-1", ["plan-1"]], ["question", ["plan-1", "loop", "question"]], ["loop", ["plan-1", "loop"]], ["summary", ["plan-1", "loop", "summary"]]])
  test(`an epic whose issue somebody closes at its ${when} ends there and publishes nothing`, async (t) => {
    const e = await closedAt(t, when);
    assert.match(e.said, ENDS);
    assert.match(e.told, /somebody closed this issue\. Open it again, then use `\/t3 resume` to go on/);
    assert.deepEqual([e.did, e.hub.pulls, e.pushed], [did, [], "main"]);
  });

test("an epic whose issue stays open publishes its work", async (t) => {
  const { did, hub, pushed } = await closedAt(t, "never");
  assert.deepEqual([did, hub.pulls.length, pushed], [["plan-1", "loop", "summary"], 1, "epic/closed\nmain"]);
});

test("an epic whose push a hook refuses publishes nothing once somebody has closed its issue", async (t) => {
  const e = stage(t);
  const hook = join(e.platform, ".git/hooks/pre-push");
  mkdirSync(dirname(hook), { recursive: true });
  let tries = 0;
  beforeStep("gh-push-platform", () => tries++ ? rmSync(hook, { force: true }) : writeFileSync(hook, "#!/bin/sh\necho refused >&2\nexit 1\n", { mode: 0o755 }));
  assert.match(await e.go(), /refused/);
  e.close();
  assert.match(await e.go(), /Somebody closed \S+, which ends the work on it\. Open it again, then run t3 workflow resume closed\./);
  assert.deepEqual([e.hub.pulls, e.pushed], [[], "main"]);
  e.hub.reopen(issue);
  assert.equal(await e.go(), "the loops passed");
  assert.equal(e.hub.pulls.length, 1);
});

test("an epic that couldn't open its pull request or make it ready does neither once somebody has closed its issue", async (t) => {
  for (const [call, drafts] of [["pr create", []], ["pr ready", [true]]]) {
    const e = stage(t);
    e.hub.on = (args, go) => args.slice(0, 2).join(" ") === call ? refused("the network cable is gone") : go();
    assert.match(await e.go(), /network cable/);
    e.hub.on = null;
    e.close();
    assert.match(await e.go(), /Somebody closed \S+, which ends the work on it\./);
    assert.deepEqual(e.hub.pulls.map(({ isDraft }) => isDraft), drafts);
  }
});

for (const [when, did, reviewers] of [["last scout", []], ["plan-1", ["plan-1"], true], ["plan-1-review-1", ["plan-1", "plan-1-review-1"], true]]) test(`an epic whose issue somebody closes at its ${when} starts no other session`, async (t) => {
  const e = await closedAt(t, when, { reviewers });
  assert.match(e.said, ENDS);
  assert.deepEqual(e.did, did);
});

test("an epic whose issue closes with the merge of its pull request tells its end", async (t) => {
  const e = stage(t);
  e.hub.on = (args, go) => {
    const answer = go();
    return args[1] === "ready" ? refused("reply lost") : answer;
  };
  assert.match(await e.go(), /reply lost/);
  e.hub.on = null;
  e.hub.pulls[0].state = "MERGED";
  e.close();
  assert.equal(await e.go(), "the loops passed");
  assert.match(e.told, /The epic `closed` passed/);
});

test("an epic whose issue somebody closes while its architect plans asks nobody what that wants to know", async (t) => {
  const { did, said } = await closedAt(t, "plan-1", { question: "Which columns?" });
  assert.match(said, ENDS);
  assert.deepEqual(did, ["plan-1"]);
});

test("an epic that its owner stops after somebody closed its issue opens no drafts", async (t) => {
  const { said, hub, pushed } = await closedAt(t, "question", { choice: "stop" });
  assert.match(said, /the owner ended the run after the loops/);
  assert.deepEqual([hub.pulls, pushed], [[], "main"]);
});
