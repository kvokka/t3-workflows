// Somebody closes the issue of a program, which ends it: before its plan, before its build, before the merge and before the
// next milestone. The program publishes nothing after that, and goes on once the issue is open again.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { branch, cleanup, placeOf, product, run } from "../support/program.mjs";
import { git } from "../support/runtime.mjs";

after(cleanup);
const { default: program } = await import("../../workflows/program.mjs");

// A program of up to two milestones, whose issue somebody closes at `when`. `said`: how its run ended. `did`: what it had done by then.
const closedAt = async (when) => {
  const p = product();
  const issue = p.hub.issues.get(p.issue);
  const { start } = T3, { on } = p.hub;
  const did = [];
  const close = (at) => { if (at === when) issue.state = "CLOSED"; };
  T3.agent = p.history.agent(() => {
    did.push("plan");
    close("plan");
    return { outcome: "done", value: { done: false, title: "Export", task: "Export", note: "" } };
  });
  T3.start = (workflow, ...rest) => { did.push(workflow.name); close(workflow.name); return start(workflow, ...rest); };
  p.hub.on = (args, go) => { if (args.join(" ").includes("Milestone 1 merged")) close("report"); return on(args, go); };
  close("start");
  p.ended = await p.play({ milestones: 2 }).then(({ next }) => next, ({ message }) => message);
  Object.assign(p, { did, milestones: () => [...p.hub.issues.values()].filter(({ title }) => title.startsWith("Milestone")).length });
  p.reopen = async () => {
    await program.onEnd(p.input, { ...run, outcome: "failed" }).run();
    p.history.journal.clear();
    issue.state = "OPEN";
    when = "";
    did.length = 0;
    return p.play({ milestones: 1, program: run.id }, { id: "next5678" }).catch(({ message }) => message);
  };
  return p;
};
const merged = (p) => { try { return git(p.origin, "rev-parse", branch) === p.accepted; } catch { return false; } };

for (const [when, did, milestones] of [["start", [], 0], ["plan", ["plan"], 0], ["review-loop", ["plan", "review-loop"], 1]])
  test(`a program whose issue somebody closes at its ${when} ends there with nothing merged, and goes on once the issue is open`, async () => {
    const p = await closedAt(when);
    assert.match(p.ended, /Somebody closed \S+\/issues\/1, which ends the program\./);
    assert.deepEqual([p.did, p.milestones(), merged(p)], [did, milestones, false]);
    assert.match(p.said().at(-1), /Somebody closed this issue\. Open it again, then use `\/t3 resume` to go on\./);
    if (when === "start") return; // it had done nothing that another start wouldn't do
    assert.match(await p.reopen(), /merged into `program\/abcd1234`/);
    assert.deepEqual([p.did, p.milestones(), merged(p)], [["plan", "review-loop"], 1, true]);
  });

test("a program whose issue somebody closes while a milestone is told starts no other one", async () => {
  const p = await closedAt("report");
  assert.match(p.ended, /merged into `program\/abcd1234`[^]*Somebody closed \S+, which ends the program\./);
  assert.deepEqual([p.did, merged(p)], [["plan", "review-loop"], true]);
});

test("a program whose issue somebody closes during the review of its goal tells no end and makes no pull request ready", async () => {
  const p = product();
  const sessions = [];
  T3.agent = p.history.agent((name) => {
    sessions.push(name);
    if (name.startsWith("completion")) {
      p.hub.issues.get(p.issue).state = "CLOSED";
      return { outcome: "done", value: { gaps: [] } };
    }
    writeFileSync(join(placeOf(p), "ROADMAP.md"), "Done\n");
    git(placeOf(p), "add", ".");
    git(placeOf(p), "commit", "-qm", "docs: roadmap");
    return { outcome: "done", value: { done: true, note: "Export complete", coverage: [{ criterion: "Export", repo: "platform", file: "ROADMAP.md", line: 1 }] } };
  });
  await assert.rejects(p.play(), /Somebody closed \S+, which ends the program\./);
  assert.deepEqual([sessions.length, p.hub.pulls.filter((pull) => !pull.isDraft), p.said().filter((body) => body.includes("the goal is reached"))], [2, [], []]);
  assert.match(p.said().at(-1), /Somebody closed this issue\. Open it again/);
});
