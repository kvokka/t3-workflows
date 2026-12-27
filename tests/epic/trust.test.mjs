// The text of an issue in the sessions of an epic: each one gets it only while all who wrote it are on the list of trusted users.
import assert from "node:assert/strict";
import { test } from "node:test";
import { fakeGitHub } from "../support/github.mjs";
import { beforeStep, commands, fakeStep, records, replay } from "../support/runtime.mjs";
import { link, stage } from "../support/seams.mjs";

const { endExecution } = await import("../../workflows/src/engine/executions.mjs");
const { default: epic } = await import("../../workflows/epic.mjs");
const issue = "https://github.com/o/platform/issues/1";
const SAID = "PRIVATE wish of a friend";
// An epic of that issue over the scene of tests/support/seams.mjs.
const asked = (t, id, options) => {
  const scene = stage(t, id, { ...options, input: { task: undefined, issue, push: false, ...options?.input } });
  const hub = fakeGitHub("https://github.com/o/platform");
  hub.trusted = ["owner", "friend", "editor"];
  // Each repository has its issues in this one.
  commands.on = (file, args) => file === "git" && args.join(" ") === "remote get-url origin" ? `${hub.url}.git` : undefined;
  hub.issue(issue, { title: "Stock", body: SAID, author: { login: "friend" }, renames: ["editor"] });
  return Object.assign(scene, { hub });
};

test("each session of an epic that gets the text of its issue looks at the list of trusted users right before", async (t) => {
  const scene = asked(t, "looks", { seams: [link("prices", ["web"])], jobs: ["prices", "web"], input: { planReviewers: [{}] }, answers: { "seam-1-review": { note: "", fixes: [{ repo: "web", fix: "name it" }] } } });
  const { step } = T3, looked = new Set();
  T3.step = fakeStep((name, options, body) => { if (name.endsWith("/writers")) looked.add(name.slice(0, -"/writers".length)); return step(name, options, body); });
  await scene.run();
  const told = [...scene.sessions].filter(([, { brief }]) => brief.includes(SAID)).map(([name]) => name).sort();
  assert.deepEqual(told, [...looked].sort());
  for (const name of ["scout-prices", "plan-1", "plan-1-review-1", "seam-1-prices/serve", "seam-1-web/use", "seam-1-review", "seam-1-web/fix-consumer", "summary"]) assert.ok(looked.has(name), name);
});

test("an epic whose task a command gave asks for the writer of that alone, whoever wrote the issue", async (t) => {
  const scene = asked(t, "given", { seams: [], jobs: ["prices"], input: { task: "Keep the export", writers: ["other"] } });
  scene.hub.trusted = ["other"];
  beforeStep("planning-hints", () => { scene.hub.trusted = ["owner", "friend", "editor"]; });
  await assert.rejects(scene.run(), /and other, who wrote in it, has left/);
  assert.deepEqual([...scene.sessions].map(([name, { brief }]) => [name, brief.includes("Keep the export")]).sort(), [["scout-platform", true], ["scout-prices", true]]);
  assert.deepEqual(records.get(`inputs/epic/given/given ${issue}`).writers, ["other"]);
});

test("an epic whose issue has the text of somebody who left the list since waits for a person, and goes on once they are back", async (t) => {
  const scene = asked(t, "waits", { seams: [], jobs: ["prices"] });
  const history = replay();
  const briefs = new Map();
  T3.agent = history.agent((name, { brief }) => { briefs.set(name, brief); return { outcome: "failed", reason: "no result" }; });
  const { paths } = scene;
  const go = () => history.run(epic.body({ project: paths.platform, issue, worktrees: paths, planReviewers: [], push: false }, { id: "waits" }));
  // Whoever changed the title alone counts as well.
  beforeStep("planning-hints", () => { scene.hub.trusted = ["owner", "friend"]; });
  await assert.rejects(go(), (error) => error.message.startsWith(`The next session would get the request of ${issue}, and editor, who wrote in it, has left the list of trusted users since. Add them again, then run t3 workflow resume waits. `));
  assert.deepEqual([...briefs.keys()].sort(), ["scout-platform", "scout-prices"]);
  // The list of another repository says nothing of the people here.
  scene.hub.trusted = ["friend", "editor"];
  T3.step = history.step;
  const { on } = commands;
  commands.on = (file, args) => file === "git" && args.join(" ") === "remote get-url origin" ? "https://github.com/fork/platform.git" : on(file, args);
  await assert.rejects(go(), /is no issue of fork\/platform/);
  commands.on = on;
  assert.ok(!briefs.has("plan-1"));
  // An edit of somebody else after the epic has read the text is none that a session gets.
  Object.assign(scene.hub.issues.get(issue), { body: "Another wish", lastEditedAt: "later" });
  scene.hub.trusted = ["Friend", "EDITOR"];
  await assert.rejects(go(), /the owner ended the run/);
  assert.ok(briefs.get("plan-1").includes(SAID));
  assert.deepEqual(records.get(`inputs/epic/waits/waits ${issue}`).writers, ["friend", "editor"]);
  // A new process asks nobody about the sessions that had the text before.
  const names = [...briefs.keys()];
  endExecution("waits");
  scene.hub.trusted = [];
  await assert.rejects(go(), /the owner ended the run/);
  assert.deepEqual([...briefs.keys()], names);
});
