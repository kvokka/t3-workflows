// Program history survives a failed GitHub request, a changed origin and a new run.
import assert from "node:assert/strict";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { commands, fakeStep, git, records, refused, replay } from "../support/runtime.mjs";
import { fakeGitHub } from "../support/github.mjs";
import { sandbox } from "../support/repos.mjs";

const { dir, repo, cleanup } = sandbox("program-history");
after(cleanup);
const root = repo("shop", { files: { "PRD.md": "# Export orders" } });
const url = "https://github.com/o/shop/issues/1";
const input = { root, base: "feature", goal: "PRD.md" };
// GitHub is out, or loses its reply to the creation of the issue. It answers an address in any case with the issue's own.
const hub = fakeGitHub("https://github.com/o/shop");
let outage = true;
hub.on = (args, go) => {
  if (outage) return refused("service unavailable");
  if (args[1] === "create") return go(), refused("response lost");
  return args.at(-1) === `url=${url.replace("shop", "Shop")}` ? { data: { resource: hub.issues.get(url) } } : go();
};
commands.on = (file, args) => {
  if (file === "git") assert.ok(["remote", "rev-parse", "--literal-pathspecs", "cat-file"].includes(args[0]), args.join(" "));
};

const prd = join(root, "PRD.md");
git(root, "branch", "feature");
const initialRoot = git(root, "rev-parse", "feature");
writeFileSync(prd, "# Different scope");
git(root, "commit", "-qam", "docs: change main");
writeFileSync(prd, "# Private draft");
git(root, "remote", "add", "origin", "git@github.com:o/shop.git");
const { default: program } = await import("../../workflows/program.mjs");
const { cancelIssue, programIssue, programName } = await import("../../workflows/src/program/issue.mjs");
T3.stop = (reason) => Effect.fail(new Error(reason));
const expected = { initialRoot, headline: "Export orders", file: "PRD.md" };
const resume = (id, issue) => programIssue({ ...input, program: id, issue }, id, input.goal).run();

test("a goal too large to resume from stops the program before an issue is made", async () => {
  const large = { root, goal: "私".repeat(20_000) };
  await assert.rejects(programIssue(large, "oversize", "Goal", "oversize").run(), /PRD.md/);
  assert.equal(hub.calls.length, 0);
});

test("a program is named after the heading of its goal at the base, or after the goal", async () => {
  assert.deepEqual(await programName({ ...input, goal: prd }, "absolute").run(), expected);
  assert.equal((await programName({ root, goal: "Build a shop" }, "plain").run()).headline, "Build a shop");
});

test("after an outage and a lost reply to its creation, only the issue step runs again and makes no second issue", async () => {
  const history = replay();
  const step = T3.step;
  T3.step = fakeStep((name, options, body) => {
    if (name === "gh-type") return Effect.fail(new Error("issue ready"));
    assert.ok(["headline", "history", "issue"].includes(name), name);
    return step(name, options, body);
  });
  const run = () => history.run(program.body(input, { id: "aa001122dead" }));
  await assert.rejects(run(), /service unavailable/);
  git(root, "branch", "-f", "feature", "main");
  outage = false;
  await assert.rejects(run(), /response lost/);
  const issue = hub.issues.get(url);
  assert.equal(issue.title, "Export orders");
  assert.ok(!issue.body.includes(input.goal));
  assert.match(issue.body, /<!-- t3 program aa001122 -->$/);
  await assert.rejects(run(), /issue ready/);
  assert.equal(hub.calls.filter((call) => call.startsWith("issue create")).length, 1);
  assert.equal(await cancelIssue(input, "aa001122").run(), url);
});

test("a resume of that program reads its pinned issue with the goal retired and the origin gone, and never another", async () => {
  T3.step = fakeStep((_name, _options, body) => body);
  rmSync(prd);
  git(root, "commit", "-qam", "docs: retire goal");
  const nextRun = { ...input, program: "aa001122", goal: prd };
  assert.deepEqual(await programName(nextRun, "aa001122").run(), expected);
  assert.deepEqual(await programName({ ...nextRun, milestone: 2 }, "aa001122").run(), expected);
  assert.equal((await resume("aa001122")).title, expected.headline);
  git(root, "remote", "remove", "origin");
  outage = true;
  await assert.rejects(resume("aa001122"), /service unavailable/);
  outage = false;
  assert.equal((await resume("aa001122")).url, url);
  await assert.rejects(resume("aa001122", `${url}2`), /cannot switch/);
  assert.equal((await resume("b", url.replace("shop", "Shop"))).url, url);
  assert.equal((await resume("b", url)).url, url);
  assert.equal((await resume("b")).url, url);
});

test("a root without a GitHub origin and no issue stops the program, which pins nothing and asks GitHub nothing", async () => {
  const before = hub.calls.length;
  git(root, "remote", "add", "origin", join(dir, "o", "mirror"));
  await assert.rejects(resume("c"), /has no GitHub origin\. Give the root a GitHub origin or pass `issue`/);
  assert.ok(!records.has("program/c/issue"));
  assert.equal(await cancelIssue(input, "c").run(), null);
  assert.equal(hub.calls.length, before);
  // Either of them starts it.
  assert.equal((await resume("c", url)).url, url);
  git(root, "remote", "set-url", "origin", "https://github.com/o/shop.git");
  outage = true;
  await assert.rejects(resume("d"), /service unavailable/);
});
