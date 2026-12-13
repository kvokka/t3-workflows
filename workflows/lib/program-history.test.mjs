// Program history survives a failed GitHub request, a changed origin and a new run.
import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mock } from "node:test";
import { fakeStep, records } from "./test-runtime.mjs";

const dir = mkdtempSync(join(tmpdir(), "program-history-"));
const root = join(dir, "o", "shop");
const git = (...args) => childProcess.execFileSync("git", args, { cwd: root });
const url = "https://github.com/o/shop/issues/1";
const input = { root, goal: "Build a shop" };
const { execFile } = childProcess;
let outage = true, issue, creates = 0, calls = 0;
mock.method(childProcess, "execFile", (file, args, options, done) => {
  if (file === "git") {
    assert.equal(args[0], "remote");
    return execFile(file, args, options, done);
  }
  assert.equal(file, "gh");
  calls++;
  const respond = (data) => done(null, JSON.stringify(data), "");
  if (outage) return done({ code: 1 }, "", "service unavailable");
  if (args[1] === "list") return respond(issue ? [issue] : []);
  if (args[1] === "create") {
    creates++;
    issue = { url, title: args[3], body: args[5], viewerDidAuthor: true };
    assert.ok(!issue.body.includes(input.goal));
    assert.match(issue.body, /<!-- t3 program aa001122 -->$/);
    return done({ code: 1 }, "", "response lost");
  }
  assert.equal(args[1], "graphql");
  if (args.at(-1) === `url=${url}2`) return respond({ data: { resource: { ...issue, url: url + "2" } } });
  assert.equal(args.at(-1).toLowerCase(), `url=${url}`);
  return respond({ data: { resource: issue } });
});
syncBuiltinESMExports();

try {
  process.env.HOME = dir;
  mkdirSync(root, { recursive: true });
  git("init", "-qb", "main");
  git("remote", "add", "origin", "git@github.com:o/shop.git");
  const { default: program } = await import("../program.mjs");
  const { cancelIssue, programIssue } = await import("./program-issue.mjs");
  const { settledAt } = await import("./program-told.mjs");

  // Stop before creating an issue. Local history has no comment to fit.
  T3.stop = (reason) => Effect.fail(new Error(reason));
  const large = { root, goal: "私".repeat(20_000) };
  await assert.rejects(programIssue(large, "oversize", "Goal", "oversize").run(), /PRD.md/);
  assert.equal(calls, 0);

  // Only the failed issue step runs again on resume. Nothing can start a local milestone.
  const journal = new Map();
  T3.step = fakeStep((name, options, body) => {
    if (journal.has(name)) return Effect.succeed(journal.get(name));
    if (name === "gh-type") return Effect.fail(new Error("issue ready"));
    assert.ok(["headline", "history", "issue"].includes(name), name);
    return Effect.map(body, (value) => (journal.set(name, value), value));
  });
  const run = () => program.body(input, { id: "aa001122dead" }).run();
  await assert.rejects(run(), /service unavailable/);
  outage = false;
  await assert.rejects(run(), /response lost/);
  await assert.rejects(run(), /issue ready/);
  assert.equal(creates, 1);
  assert.equal(await cancelIssue(input, "aa001122").run(), url);

  // Resuming without an explicit issue reads the pinned URL even if the origin is gone.
  T3.step = fakeStep((_name, _options, body) => body);
  const resume = (id, issue) => programIssue({ ...input, program: id, issue }, id, input.goal).run();
  git("remote", "remove", "origin");
  outage = true;
  await assert.rejects(resume("aa001122"), /service unavailable/);
  outage = false;
  assert.equal((await resume("aa001122")).url, url);
  await assert.rejects(resume("aa001122", `${url}2`), /cannot switch/);
  assert.equal((await resume("b", url.replace("shop", "Shop"))).url, url);
  assert.equal((await resume("b", url)).url, url);
  assert.equal((await resume("b")).url, url);

  // A local program stays local. Its successor still gets the first stand's verdict.
  const before = calls;
  git("remote", "add", "origin", join(dir, "o", "mirror"));
  assert.equal(await resume("c"), null);
  assert.equal(await programIssue(large, "c", "Goal", "local").run(), null);
  records.set("program/c/m1", { fell: true, report: "Stand failed", before: null });
  git("remote", "set-url", "origin", "https://github.com/o/shop.git");
  const next = await programIssue({ ...input, program: "c", milestone: 2 }, "c", input.goal).run();
  assert.equal(next, null);
  assert.equal((await settledAt(root, next, "c", 1).run()).fell, true);
  assert.equal(await cancelIssue(input, "c").run(), null);
  assert.equal(calls, before);
  await assert.rejects(resume("c", url), /cannot switch/);
  records.delete("program/c/issue");
  await assert.rejects(resume("c"), /local milestone history/);
  assert.equal(calls, before + 1);
  outage = true;
  await assert.rejects(resume("d"), /service unavailable/);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
