// Somebody closes the issue of an epic, which ends it: before its plan, before each wave of its loops and before its end. The epic publishes
// nothing after that.
import assert from "node:assert/strict";
import { test } from "node:test";
import { fakeGitHub } from "../support/github.mjs";
import { wordKey } from "../support/records.mjs";
import { GATE, mapOf, sandbox } from "../support/repos.mjs";
import { fakeStart, git, records, replay } from "../support/runtime.mjs";

Object.assign(T3, { stop: (reason) => Effect.fail(new Error(reason)), subject: () => Effect.void });
const { default: epic } = await import("../../workflows/epic.mjs");
const { tree } = await import("../../workflows/src/git/tree.mjs");

const url = "https://github.com/o/platform";
const issue = `${url}/issues/1`;

// An epic with a task for its platform alone, whose issue somebody closes during the session, the loop or the question `when`.
const closedAt = async (t, when) => {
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
  const at = (name) => {
    if (!name.startsWith("scout-")) did.push(name);
    if (name === when) hub.issues.get(issue).state = "CLOSED";
  };
  if (when === "start") hub.issues.get(issue).state = "CLOSED";
  T3.agent = agent((name) => {
    at(name);
    if (name.startsWith("scout-")) return { outcome: "done", value: { involved: true, digest: name } };
    return { outcome: "done", value: name === "summary" ? { done: "built", owner: [], details: "" }
      : { title: "Build", shared: "", criteria: ["built"], seams: [], repos: [{ repo: "platform", task: "build", done: "works" }] } };
  });
  T3.ask = () => Effect.sync(() => (at("question"), { value: { choice: did.filter((name) => name === "question").length > 1 ? "stop" : "more" } }));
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
  const said = await run(epic.body({ project: platform, issue, planReviewers: [] }, { id: "closed" })).then((value) => value.outcome ?? JSON.stringify(value), ({ message }) => message);
  return { did, said, hub, pushed: git(`${platform}.git`, "branch", "--format=%(refname:short)"), told: hub.issues.get(issue).comments.at(-1).body };
};

for (const [when, did] of [["start", []], ["plan-1", ["plan-1"]], ["question", ["plan-1", "loop", "question", "summary"]], ["loop", ["plan-1", "loop", "summary"]]])
  test(`an epic whose issue somebody closes at its ${when} ends there and publishes nothing`, async (t) => {
    const e = await closedAt(t, when);
    assert.match(e.said, /somebody closed \S+\/issues\/1, which ends the epic\. Open it again, then use \/t3 resume to go on/);
    assert.match(e.told, /somebody closed this issue\. Open it again, then use `\/t3 resume` to go on/);
    assert.deepEqual([e.did, e.hub.pulls, e.pushed], [did, [], "main"]);
  });

test("an epic whose issue stays open publishes its work", async (t) => {
  const { did, hub, pushed } = await closedAt(t, "never");
  assert.deepEqual([did, hub.pulls.length, pushed], [["plan-1", "loop", "summary"], 1, "epic/closed\nmain"]);
});
