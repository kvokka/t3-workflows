// The issue a program keeps its history on: found or opened once, pinned before GitHub is asked, and never another one,
// through a failed request, a changed origin and a new run.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { fakeGitHub } from "../support/github.mjs";
import { sandbox } from "../support/repos.mjs";
import { commands, fakeStep, git, records, refused, replay } from "../support/runtime.mjs";

T3.stop = (reason) => Effect.fail(new Error(reason));
const { default: program } = await import("../../workflows/program.mjs");
const { cancelIssue, programIssue, programName } = await import("../../workflows/src/program/issue.mjs");
const { settingsFrom } = await import("../../workflows/src/settings/file.mjs");

const folders = [];
after(() => folders.forEach((cleanup) => cleanup()));
const { step } = T3;
const url = "https://github.com/o/shop/issues/1";
const settings = settingsFrom("", "settings.toml");
// Naming a program and finding its issue read the checkout, and never ask its origin. What a run needs is there.
commands.on = (file, args) => {
  if (args.includes("--dry-run") || args[0] === "var") return "";
  if (file === "git") assert.ok(["remote", "rev-parse", "--literal-pathspecs", "cat-file"].includes(args[0]), args.join(" "));
};

// A shop on GitHub whose branch `feature` holds the goal; main and the working copy hold other texts. While `outage` is
// set, GitHub refuses everything. `program(id, more)` finds or opens the issue of a program.
const shop = () => {
  records.clear();
  T3.step = step;
  const { dir, repo, cleanup } = sandbox("program-history");
  folders.push(cleanup);
  const project = repo("shop", { files: { "PRD.md": "# Export orders" } });
  git(project, "remote", "set-url", "origin", "git@github.com:o/shop.git");
  git(project, "branch", "feature");
  const start = git(project, "rev-parse", "feature");
  const prd = join(project, "PRD.md");
  writeFileSync(prd, "# Different scope");
  git(project, "commit", "-qam", "docs: change main");
  writeFileSync(prd, "# Private draft");
  const hub = fakeGitHub("https://github.com/o/shop");
  const input = { project, base: "feature", goal: "PRD.md" };
  const s = { dir, project, prd, hub, input, start, outage: false };
  // GitHub answers an address in any case with the issue's own.
  hub.on = (args, go) => s.outage ? refused("service unavailable")
    : args.at(-1) === `url=${url.replace("shop", "Shop")}` ? { data: { resource: hub.issues.get(url) } } : go();
  s.program = (id, more, own = settings) => programIssue({ ...input, ...more }, id, "Export orders", id, own).run();
  return s;
};

test("a goal too large to seal on the issue stops the program before an issue is made, and one kept in T3 alone has no such limit", async () => {
  const s = shop();
  const goal = "私".repeat(20_000);
  await assert.rejects(s.program("oversize", { goal }, settingsFrom('[commands]\nidentity = "key"', "settings.toml")), /PRD.md/);
  assert.equal(s.hub.calls.length, 0);
  assert.equal((await s.program("kept", { goal })).url, url);
});

test("a program is named after the heading of its goal at the base, or after the goal", async () => {
  const { input, prd, project, start } = shop();
  assert.deepEqual(await programName({ ...input, goal: prd }, "absolute").run(), { start, headline: "Export orders", file: "PRD.md" });
  assert.equal((await programName({ project, goal: "Build a shop\nwith a cart" }, "plain").run()).headline, "Build a shop");
});

test("after an outage and a lost reply to its creation, only the issue step runs again and makes no second issue", async () => {
  const s = shop();
  const history = replay();
  const { step: journalled } = T3;
  T3.step = fakeStep((name, options, body) => {
    if (name === "gh-type") return Effect.fail(new Error("issue ready"));
    assert.ok(name.startsWith("started/") || ["settings", "settings-kept", "host", "headline", "home", "history", "issue", "records", "open"].includes(name), name);
    return journalled(name, options, body);
  });
  const run = () => history.run(program.body(s.input, { id: "aa001122dead" }));
  s.outage = true;
  await assert.rejects(run(), /service unavailable/);
  git(s.project, "branch", "-f", "feature", "main");
  s.outage = false;
  s.hub.on = (args, go) => args[1] === "create" ? (go(), refused("response lost")) : go();
  await assert.rejects(run(), /response lost/);
  const issue = s.hub.issues.get(url);
  assert.equal(issue.title, "Export orders");
  assert.ok(!issue.body.includes("PRD.md"));
  assert.match(issue.body, /<!-- t3 program aa001122 -->$/);
  await assert.rejects(run(), /issue ready/);
  assert.equal(s.hub.calls.filter((call) => call.startsWith("issue create")).length, 1);
  assert.equal(await cancelIssue(s.input, "aa001122").run(), url);
});

test("two runs of a program that both find no issue open one between them", async () => {
  const s = shop();
  const { within } = T3;
  let last = Promise.resolve();
  T3.within = (pool, { limit }, body) => {
    assert.deepEqual([pool, limit], ["program-issue", 1]);
    return Effect.promise(() => (last = last.then(() => body.run())));
  };
  try {
    const [one, two] = await Promise.all([s.program("aa"), s.program("aa", { program: "aa" })]);
    assert.equal(one.url, two.url);
    assert.equal(s.hub.calls.filter((call) => call.startsWith("issue create")).length, 1);
  } finally {
    T3.within = within;
  }
});

test("a program gone on with reads its pinned issue with the goal retired, and never another nor without the origin", async () => {
  const s = shop();
  const named = await programName(s.input, "aa").run();
  assert.equal((await s.program("aa")).url, url);
  git(s.project, "checkout", "-q", "--", "PRD.md");
  git(s.project, "rm", "-q", "PRD.md");
  git(s.project, "commit", "-qm", "docs: retire goal");
  const next = { ...s.input, program: "aa", goal: s.prd };
  assert.deepEqual(await programName(next, "aa").run(), named);
  assert.deepEqual(await programName({ ...next, chain: { first: "aa", milestone: 2, report: "" } }, "aa").run(), named);
  s.outage = true;
  await assert.rejects(s.program("aa", { program: "aa" }), /service unavailable/);
  s.outage = false;
  assert.equal((await s.program("aa", { program: "aa" })).title, "Export orders");
  await assert.rejects(s.program("aa", { program: "aa", issue: `${url}2` }), /cannot switch/);
  git(s.project, "remote", "remove", "origin");
  await assert.rejects(s.program("aa", { program: "aa" }), /No such remote 'origin'/);
});

test("a run gets the tag that leads commands to it before it asks GitHub, and none where its program reports elsewhere", async (t) => {
  const s = shop();
  const tags = [];
  const { tags: untagged } = T3;
  t.after(() => { T3.tags = untagged; });
  T3.tags = (list) => Effect.sync(() => { tags.push(...list); });
  s.hub.issue(url, { title: "Export" });
  records.set("program/e/issue", { url: "https://github.com/o/api/issues/12" });
  // It names another issue than the program has, or belongs to another repository.
  for (const [given, why] of [[url, /cannot switch its history/], [undefined, /api\/issues\/12 is no issue of o\/shop/]]) {
    await assert.rejects(s.program("e", { program: "e", issue: given }), why);
    assert.equal(await cancelIssue({ ...s.input, issue: given }, "e").run(), null);
  }
  assert.deepEqual([tags, s.hub.calls], [[], []]);
  records.delete("program/e/issue");
  s.outage = true;
  await assert.rejects(s.program("e", { program: "e", issue: url }), /service unavailable/);
  await assert.rejects(s.program("f"), /service unavailable/);
  assert.deepEqual(tags, ["program-e", "program-f"]);
  // Two runs were given different issues while T3 kept none. The one that GitHub answers first has the program.
  s.outage = false;
  s.hub.issue(`${url}2`, { title: "Export" });
  await s.program("e", { program: "e", issue: url });
  T3.step = fakeStep((name, _, body) => name === "home" ? Effect.succeed(null) : body);
  await assert.rejects(s.program("e", { program: "e", issue: `${url}2` }), /cannot switch its history/);
});

test("a program given an issue pins the address GitHub has for it, whatever its case", async () => {
  const s = shop();
  s.hub.issue(url, { title: "Export" });
  for (const issue of [url.replace("shop", "Shop"), url, undefined]) assert.equal((await s.program("b", { issue })).url, url);
  assert.deepEqual(records.get("program/b/issue"), { url });
  assert.equal(await cancelIssue({ ...s.input, issue: url.replace("shop", "Shop") }, "b").run(), url);
});

test("each run of a program takes any address that GitHub knows for its issue, and the issue that a run before was about to look for", async () => {
  const s = shop();
  const { on } = s.hub;
  s.hub.issue(url, { title: "Export" });
  for (const [i, given] of [`${url}#issue-2345678`, url.replace("https://", "http://www.")].entries()) {
    const id = `g${i}`;
    s.hub.on = (args, go) => args.at(-1) === `url=${given}` ? { data: { resource: s.hub.issues.get(url) } } : on(args, go);
    for (const chain of [undefined, { first: id, milestone: 2, report: "" }]) assert.equal((await s.program(id, { issue: given, ...(chain && { program: id, chain }) })).url, url);
    assert.equal(await cancelIssue({ ...s.input, issue: given }, id).run(), url);
  }
  s.hub.on = on;
  // The run before stopped with nothing but its place in the store. The issue it would find counts, and no other.
  s.hub.issue(url, { title: "Export", body: "<!-- t3 program h -->", viewerDidAuthor: true });
  for (const [issue, taken] of [[`${url}2`, false], [url, true]]) {
    s.hub.issues.get(issue) ?? s.hub.issue(issue, { title: "Other" });
    records.set("program/h/issue", {});
    if (taken) assert.equal((await s.program("h", { program: "h", issue })).url, url);
    else await assert.rejects(s.program("h", { program: "h", issue }), /cannot switch its history/);
  }
});

test("a project without a GitHub origin stops the program, which pins nothing and asks GitHub nothing, and so does an issue of another repository", async () => {
  const s = shop();
  git(s.project, "remote", "set-url", "origin", join(s.dir, "o", "mirror"));
  await assert.rejects(s.program("c"), /has no GitHub origin\. Give it one/);
  assert.ok(!records.has("program/c/issue"));
  assert.equal(await cancelIssue(s.input, "c").run(), null);
  assert.equal(s.hub.calls.length, 0);
  s.hub.issue(url, { title: "Export" });
  await assert.rejects(s.program("c", { issue: url }), /is no issue of o\/mirror/);
  assert.equal(s.hub.calls.length, 0);
  git(s.project, "remote", "set-url", "origin", "https://github.com/o/shop.git");
  s.outage = true;
  await assert.rejects(s.program("d"), /service unavailable/);
});
