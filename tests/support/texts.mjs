// The texts that a run gives an issue or a pull request on the played GitHub, with people who edit them at the same time.
import assert from "node:assert/strict";
import { fakeGitHub } from "./github.mjs";
import { records, refused } from "./runtime.mjs";

const { marker } = await import("../../workflows/src/github/gh.mjs");
const { ownIssue, subIssue } = await import("../../workflows/src/github/issues.mjs");
const { pullRequest, setPulls } = await import("../../workflows/src/github/pulls.mjs");

export const cwd = "/o/shop";
export const url = "https://github.com/o/shop/issues/1";
export const task = marker("epic", "abc", "api");
export const shop = () => {
  const hub = fakeGitHub("https://github.com/o/shop");
  hub.issue(url, { title: "Goal", body: "Goal body" });
  return hub;
};
// The same for a task and for a pull request: `put(words)` gives it the title and the text, `all()` has the one it made.
export const kinds = {
  task: (hub) => ({
    put: ({ title = "Work", body = "Build it" } = {}) => subIssue("run", cwd, url, task, title, body).run(),
    all: () => [...hub.issues.values()].slice(1),
    foot: `\n\n${task}`,
    edits: "issue edit", creates: "issue create",
  }),
  pull: (hub) => ({
    put: ({ title = "Work", body = "Build it" } = {}) => pullRequest(cwd, "epic/abc", null, { title, body: () => body, draft: true }).run(),
    all: () => hub.pulls,
    foot: "",
    edits: "pr edit", creates: "pr create",
  }),
};
export const started = (kind) => {
  records.clear();
  const hub = shop();
  const { put, all, foot, edits, creates } = kinds[kind](hub);
  const count = (what) => hub.calls.filter((line) => line.startsWith(what)).length;
  const cut = async (what, lost, words) => {
    hub.on = (args, go) => args.slice(0, 2).join(" ") === what ? (lost === "reply" && go(), refused("offline")) : go();
    await assert.rejects(put(words), /offline/);
    hub.on = null;
  };
  return { hub, put, cut, foot, edits, creates, made: () => { assert.equal(all().length, 1); return all()[0]; }, sent: () => count(edits) };
};
// A person writes above the text, and gives it another title.
export const touch = (hub, place) => hub.rewrite(place.url, `My edit\n${place.body}`, "My title");

// `act(address)` right before the next edit of a run, which has read the text by then. `lost`: that edit loses its reply.
export const atEdit = (hub, act, lost) => {
  hub.on = (args, go) => {
    if (args[1] !== "edit") return go();
    hub.on = null;
    act(args[2]);
    const answer = go();
    return lost ? refused("reply lost") : answer;
  };
};
// A pull request that is ready and closes the issue `url`, `back()` to draft, and `again()` the same final words for it.
export const closed = `Closes ${url}.`, held = `Part of ${url}.<!-- closes -->`;
export const finished = async () => {
  const { hub, made } = started("pull");
  const again = () => pullRequest(cwd, "epic/abc", made().headRefOid, { title: "Work", body: () => `Build it\n\nCloses ${url}.`, closing: url }).run();
  await pullRequest(cwd, "epic/abc", null, { title: "Work", body: () => `Build it\n\nCloses ${url}.`, closing: url }).run();
  const pulls = [{ path: cwd, head: made().headRefOid = "abc", url: made().url }];
  await setPulls("run", "epic/abc", pulls).run();
  return { hub, made, again, back: () => setPulls("run", "epic/abc", pulls, url).run() };
};

// The issue of a task and the one a program opens for itself: `open()` puts it there, or finds it when the step runs again.
export const issues = {
  task: () => subIssue("run", cwd, url, task, "Work", "Build it").run(),
  own: () => ownIssue("run", cwd, task, "Work", "Build it").run().then((made) => made.url),
};
export const lines = `\n\n${task}`;
export const edited = (hub) => hub.calls.filter((line) => line.startsWith("issue edit")).length;
export const long = (length) => "a".repeat(length - 4) + "LAST";
export const MOST = 65_536; // the characters GitHub takes in a body
