// The issues that a run closes, each with a comment. A step can run again at any time, and a person can have opened the issue
// again since, or edited or deleted the comment.
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { fakeGitHub } from "../support/github.mjs";
import { records, refused } from "../support/runtime.mjs";

const { marker } = await import("../../workflows/src/github/gh.mjs");
const { abandon, close, closeTasks, forgetClose } = await import("../../workflows/src/github/issues.mjs");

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

test("an issue that a person opens again on the advice of a run closes with a new comment", async () => {
  const hub = shop();
  const issue = hub.issues.get(url);
  const finish = () => close("run", cwd, url, end, "Done", "completed").run();
  await finish();
  Object.assign(issue.comments[0], { body: "Mine", lastEditedAt: "now" });
  await forgetClose(url, end).run();
  hub.reopen(url);
  assert.equal(await finish(), issue.comments[1].url);
  assert.deepEqual([issue.state, issue.comments[1].body], ["CLOSED", `Done\n\n${end}`]);
});

test("a close repeated after any number of later comments looks back to its own one, and closes nothing where GitHub does not show it", async () => {
  const done = marker("epic", "abc", "end", "passed");
  for (const later of [0, 98, 99, 100, 101, 250])
    for (const lost of ["reply", "request"]) {
      records.clear();
      const hub = shop();
      hub.comment(url, "Before", { author: { login: "owner" }, viewerDidAuthor: false });
      hub.on = (args, go) => args[1] === "close" ? (lost === "reply" && go(), refused("offline")) : go();
      const finish = () => close("run", cwd, url, done, "Done", "completed").run();
      await assert.rejects(finish(), /offline/);
      const [, said] = hub.issues.get(url).comments;
      if (lost === "reply") hub.reopen(url);
      for (let n = 0; n < later; n++) hub.comment(url, `Later ${n}`, { author: { login: "owner" }, viewerDidAuthor: false });
      // A page that cannot be read, and a history without that comment, decide nothing.
      const pages = Math.ceil((later + 1) / 100);
      for (const broken of lost === "reply" ? [] : [pages, "gone"]) {
        const { events } = hub.issues.get(url);
        let page = 0;
        hub.on = (args, go) => args.join(" ").includes("REOPENED_EVENT") && ++page === broken ? refused("HTTP 502") : go();
        if (broken === "gone") hub.issues.get(url).events = events.filter((event) => event.url !== said.url);
        await assert.rejects(finish(), broken === "gone" ? /does not show \S+#issuecomment-2 in the history of .* It stays open/ : /HTTP 502/);
        hub.issues.get(url).events = events;
        assert.deepEqual([closed(hub), hub.issues.get(url).state], [1, "OPEN"], `${later} later, ${broken}`);
      }
      hub.on = null;
      assert.equal(await finish(), said.url);
      assert.deepEqual([closed(hub), hub.issues.get(url).state], lost === "reply" ? [1, "OPEN"] : [2, "CLOSED"], `${later} later, ${lost} lost`);
    }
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
  for (const address of [url, "real"]) assert.match(hub.issues.get(address).comments.at(-1).body, /^Stopped\n\n<!-- t3 epic abc end cancelled -->$/);
});
