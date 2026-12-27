// The issues that a run closes, each with a comment. A step can run again at any time, and a person can have opened the issue
// again since, or edited or deleted the comment.
import assert from "node:assert/strict";
import { plain } from "../support/records.mjs";
import { beforeEach, test } from "node:test";
import { fakeGitHub } from "../support/github.mjs";
import { records, refused } from "../support/runtime.mjs";

const { marker } = await import("../../workflows/src/github/gh.mjs");
const { abandon, adviseReopening, close, closeTasks, subIssue } = await import("../../workflows/src/github/issues.mjs");

beforeEach(() => records.clear());
const cwd = "/o/shop";
const url = "https://github.com/o/shop/issues/1";
const task = marker("epic", "abc", "api");
const quoted = `${task}\n\n${marker("epic", "def", "web")}\r\n`;
const end = marker("epic", "abc", "end", "cancelled");
const shop = () => {
  const hub = fakeGitHub("https://github.com/o/shop");
  hub.issue(url, { title: "Goal", body: "Goal body" });
  return hub;
};

const closed = (hub) => hub.calls.filter((line) => line.startsWith("issue close")).length;
// What a person does to an issue after the run has closed it.
const reopened = (hub, issue, change) => {
  hub.reopen(issue.url);
  const [said] = issue.comments;
  if (change === "edited") Object.assign(said, { body: "Not done, see below", lastEditedAt: "2025-01-01T01:00:00Z" });
  if (change === "deleted") Object.assign(issue, { comments: [], events: issue.events.filter((event) => event.url !== said.url) });
};

test("a repeated close leaves an issue open that a person has opened again, wherever the first one was cut off and whatever became of its comment", async () => {
  for (const change of ["none", "edited", "deleted"])
    // The reply to the close gets lost, or T3 stops after it and before the result of the step is in the journal.
    for (const cut of ["reply", "step"]) {
      records.clear();
      const hub = shop();
      const issue = hub.issues.get(url);
      const finish = (run = "run") => close(run, cwd, url, end, "Done", "completed").run();
      if (cut === "reply") {
        hub.on = (args, go) => args[1] === "close" ? (go(), refused("reply lost")) : go();
        await assert.rejects(finish(), /reply lost/);
        hub.on = null;
      } else await finish();
      const [said] = issue.comments;
      // It is closed already, so nothing is left to do.
      assert.equal(await finish(), said.url);
      reopened(hub, issue, change);
      // The same goes for the run that goes on for this one.
      for (const run of ["run", "run", "next"]) assert.equal(await finish(run), said.url);
      assert.deepEqual([issue.state, issue.comments.length, closed(hub)], ["OPEN", change === "deleted" ? 0 : 1, 1], `${change}, ${cut}`);
    }
});

test("an issue that a person closes and opens again while the run is about to close it stays open", async () => {
  for (const lost of [true, false]) {
    records.clear();
    const hub = shop();
    const issue = hub.issues.get(url);
    const finish = () => close("run", cwd, url, end, "Done", "completed").run();
    hub.on = (args, go) => args[1] === "close" ? refused("offline") : go();
    if (lost) await assert.rejects(finish(), /offline/);
    let looks = 0;
    hub.on = (args, go) => {
      const answer = go();
      if (args.join(" ").includes("REOPENED_EVENT") && ++looks === 1) issue.state = "CLOSED", hub.reopen(url);
      return answer;
    };
    await finish();
    assert.deepEqual([issue.state, closed(hub)], ["OPEN", lost ? 1 : 0]);
  }
});

test("a close whose request got lost still closes the issue, also one that somebody had opened again before", async () => {
  const hub = shop();
  const issue = hub.issues.get(url);
  await close("run", cwd, url, end, "Done", "completed").run();
  hub.reopen(url);
  const later = () => close("run", cwd, url, marker("epic", "def", "end", "passed"), "Done again", "completed").run();
  hub.on = (args, go) => args[1] === "close" ? refused("request lost") : go();
  await assert.rejects(later(), /request lost/);
  hub.on = null;
  await later();
  assert.deepEqual([closed(hub), issue.state, issue.comments.length], [3, "CLOSED", 2]);
});

test("a step that closes several tasks leaves one alone that somebody opened again, whether it stopped at the next one or after the last", async () => {
  for (const change of ["none", "edited", "deleted"])
    for (const cut of ["next", "step"]) {
      records.clear();
      const hub = shop();
      const [one, two] = ["api", "web"].map((name, i) => hub.issue(`${hub.url}/issues/${i + 2}`, { parent: url, body: marker("epic", "abc", name), viewerDidAuthor: true }));
      const finish = () => closeTasks("run", cwd, url, end, "abc", "A new epic goes on").run();
      if (cut === "next") {
        hub.on = (args, go) => args[1] === "close" && args[2] === two.url ? refused("offline") : go();
        await assert.rejects(finish(), /offline/);
        hub.on = null;
      } else assert.deepEqual(await finish(), [one.url, two.url]);
      reopened(hub, one, change);
      // The result names what this attempt has closed.
      assert.deepEqual(await finish(), cut === "next" ? [two.url] : [], `${change}, ${cut}`);
      assert.deepEqual([one.state, two.state], ["OPEN", "CLOSED"], `${change}, ${cut}`);
    }
});

test("an issue that a person opens again on the advice of a run closes once more, with a new comment where they changed the old one", async () => {
  for (const changed of [true, false]) {
    records.clear();
    const hub = shop();
    const issue = hub.issues.get(url);
    const finish = () => close("run", cwd, url, end, "Done", "completed").run();
    await finish();
    if (changed) Object.assign(issue.comments[0], { body: "Mine", lastEditedAt: "now" });
    await adviseReopening(url, end).run();
    hub.reopen(url);
    assert.equal(await finish(), issue.comments.at(-1).url);
    assert.deepEqual([issue.state, issue.comments.length, plain(issue.comments.at(-1).body)], ["CLOSED", changed ? 2 : 1, `Done\n\n${end}`]);
    // The advice held for one time.
    hub.reopen(url);
    await finish();
    assert.equal(issue.state, "OPEN");
  }
});

test("a close whose request got lost closes the issue although somebody deleted its comment and had opened the issue again before that", async () => {
  const hub = shop();
  const issue = hub.issues.get(url);
  Object.assign(issue, { state: "CLOSED" });
  hub.reopen(url);
  const finish = () => close("run", cwd, url, end, "Done", "completed").run();
  hub.on = (args, go) => args[1] === "close" ? refused("offline") : go();
  await assert.rejects(finish(), /offline/);
  hub.on = null;
  const [said] = issue.comments;
  Object.assign(issue, { comments: [], events: issue.events.filter((event) => event.url !== said.url) });
  assert.equal(await finish(), said.url);
  assert.equal(issue.state, "CLOSED");
});

test("a close that cannot read the issue or lost the record of its comment closes nothing", async () => {
  const hub = shop();
  const issue = hub.issues.get(url);
  const finish = () => close("run", cwd, url, end, "Done", "completed").run();
  hub.on = (args, go) => args[1] === "close" ? refused("offline") : go();
  await assert.rejects(finish(), /offline/);
  hub.on = (args, go) => args.join(" ").includes("REOPENED_EVENT") ? refused("HTTP 502") : go();
  await assert.rejects(finish(), /HTTP 502/);
  hub.on = null;
  for (const key of [...records.keys()]) if (key.startsWith("closes/")) records.delete(key);
  await assert.rejects(finish(), /does not know whether a person opened \S+\/issues\/1 again after \S+#issuecomment-1\. It stays open/);
  assert.deepEqual([closed(hub), issue.state], [1, "OPEN"]);
});

test("the task of an epic in another repository closes also when its first close got lost", async () => {
  const hub = shop();
  const task2 = hub.issue("https://github.com/o/api/issues/4", { parent: url, body: task, viewerDidAuthor: true });
  const end2 = () => abandon("run", cwd, url, end, "abc", "Stopped").run();
  hub.on = (args, go) => args[1] === "close" ? refused("request lost") : go();
  await assert.rejects(end2(), /request lost/);
  hub.on = null;
  assert.deepEqual(await end2(), [task2.url]);
  assert.equal(task2.stateReason, "NOT_PLANNED");
});

test("abandoning an epic closes only the open issues the run made for that epic", async () => {
  const hub = shop();
  const part = (address, body, fields) => hub.issue(address, { parent: url, body, viewerDidAuthor: true, ...fields });
  part("real", task);
  part("other epic", quoted);
  part("a quote", `> ${task}`);
  part("a record", marker("epic", "abc", "end", "passed"));
  part("a longer id", marker("epic", "abcd", "web"));
  part("a stranger's", task, { viewerDidAuthor: false });
  part("a copy", task, { forged: true });
  part("closed", task, { state: "CLOSED", stateReason: "COMPLETED" });
  assert.deepEqual(await abandon("run", cwd, url, end, "abc", "Stopped").run(), ["real"]);
  assert.deepEqual([...hub.issues.values()].filter((i) => i.stateReason === "NOT_PLANNED").map((i) => i.url), ["real"]);
  for (const address of [url, "real"]) assert.match(plain(hub.issues.get(address).comments.at(-1).body), /^Stopped\n\n<!-- t3 epic abc end cancelled -->$/);
});

test("abandoning an epic closes also an issue that GitHub refused to attach, and none that a person detached", async () => {
  const hub = shop();
  hub.on = (args, go) => args.join(" ").includes("addSubIssue(") ? refused("holds 100 sub-issues already") : go();
  await assert.rejects(subIssue("run", cwd, url, task, "Title", "Task").run(), /holds 100/);
  hub.on = null;
  const [, loose] = [...hub.issues.values()];
  const detached = marker("epic", "abc", "web");
  const other = await subIssue("run", cwd, url, detached, "Web", "Task").run();
  hub.issues.get(other).parent = null;
  assert.deepEqual(await abandon("run", cwd, url, end, "abc", "Stopped").run(), [loose.url]);
  assert.deepEqual([loose.state, hub.issues.get(other).state], ["CLOSED", "OPEN"]);
});

for (const [what, cut] of [["whose creation lost its reply", "issue create"], ["that the run could not look at after its creation", "parent,id"]])
  test(`abandoning an epic closes also an issue ${what}`, async () => {
    const hub = shop();
    hub.on = (args, go) => {
      const answer = args.join(" ").includes(cut) ? go() : null;
      return answer ? refused("offline") : go();
    };
    await assert.rejects(subIssue("run", cwd, url, task, "Title", "Task").run(), /offline/);
    hub.on = null;
    const [, made] = [...hub.issues.values()];
    assert.deepEqual(await abandon("run", cwd, url, end, "abc", "Stopped").run(), [made.url]);
    assert.equal(made.state, "CLOSED");
  });

test("abandoning an epic leaves an issue that a person detached or moved after the reply to its attachment got lost", async () => {
  for (const parent of [null, "https://github.com/o/shop/issues/50"]) {
    records.clear();
    const hub = shop();
    hub.issue("https://github.com/o/shop/issues/50");
    hub.on = (args, go) => {
      const answer = go();
      return args.join(" ").includes("addSubIssue(") ? refused("reply lost") : answer;
    };
    await assert.rejects(subIssue("run", cwd, url, task, "Title", "Task").run(), /reply lost/);
    hub.on = null;
    const made = [...hub.issues.values()].at(-1);
    made.parent = parent;
    assert.deepEqual(await abandon("run", cwd, url, end, "abc", "Stopped").run(), []);
    assert.equal(made.state, "OPEN");
  }
});
