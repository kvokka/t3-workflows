// Retry setup in real worktrees through the entry points of an epic and a program, without T3.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import os from "node:os";
import { join } from "node:path";
import { mock } from "node:test";

// Run the generators of a step and await its I/O.
globalThis.Effect = {
  gen: (body) => body(),
  *promise(body) { return yield body(); },
  *tryPromise({ try: body, catch: onError }) { return yield body().catch((error) => { throw onError(error); }); },
  *succeed(value) { return value; },
  *fail(error) { throw error; },
  *flatMap(effect, next) { return yield* next(yield* effect); },
  *map(effect, f) { return f(yield* effect); },
};
globalThis.Schema = new Proxy(function () {}, { get: () => Schema, apply: () => Schema });
const run = async (effect) => {
  let next = effect.next();
  while (!next.done) next = effect.next(await next.value);
  return next.value;
};
const { configOf, worktreeOf } = await import("./epic-repos.mjs");
const { setupOf } = await import("./program-places.mjs");

const tmp = mkdtempSync(join(os.tmpdir(), "worktree-setup-"));
const root = join(tmp, "product");
const config = (value) => writeFileSync(join(root, "epic.json"), JSON.stringify(value));
const git = (path, ...args) => execFileSync("git", args, { cwd: path, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
try {
  mock.method(os, "homedir", () => tmp);
  syncBuiltinESMExports();
  mkdirSync(root);
  git(root, "init", "-q", "-b", "main");
  git(root, "config", "core.hooksPath", "/dev/null");
  writeFileSync(join(root, "t3.json"), JSON.stringify({ scripts: [
    { name: "first", command: "echo first >> attempts", runOnWorktreeCreate: true },
    { name: "setup", command: "echo setup >> attempts && test -f ready", runOnWorktreeCreate: true },
  ] }));
  writeFileSync(join(root, ".gitignore"), "attempts\nready\n");
  git(root, "add", "t3.json", ".gitignore");
  git(root, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", "project");
  const head = git(root, "rev-parse", "HEAD");
  await assert.rejects(run(configOf(root)), /no readable epic.json/);
  for (const workflow of ["epic", "program"]) {
    const branch = `${workflow}/test`;
    const path = join(tmp, ".t3", "worktrees", "product", `${workflow}-test`);
    const prepare = () => run(workflow === "epic" ? worktreeOf(root, branch, "main") : setupOf(root, branch, "main"));
    await assert.rejects(prepare(), /setup in .* exited 1/);
    writeFileSync(join(path, "ready"), "");
    const result = workflow === "epic"
      ? { path, base: head }
      : { worktree: path, roadmap: "docs/roadmap.md", repos: {}, places: { root: path }, loop: {} };
    assert.deepEqual(await prepare(), result);
    git(root, "worktree", "lock", "--reason", "owner", path);
    assert.deepEqual(await prepare(), result);
    assert.ok(git(root, "worktree", "list", "--porcelain").split("\n\n")
      .some((entry) => entry.startsWith(`worktree ${path}\n`) && entry.endsWith("locked owner")));
    assert.equal(readFileSync(join(path, "attempts"), "utf8"), "first\nsetup\nfirst\nsetup\n");
    if (workflow === "program") {
      assert.deepEqual(await run(worktreeOf(root, "epic/milestone", branch, path)), { path, base: head });
      assert.equal(git(path, "branch", "--show-current"), "epic/milestone");
      assert.deepEqual(await prepare(), result);
      assert.equal(git(path, "branch", "--show-current"), branch);
      assert.equal(readFileSync(join(path, "attempts"), "utf8"), "first\nsetup\nfirst\nsetup\n");
    }
  }

  config({ repos: { root: { path: ".", ci: "./ci" } }, roadmap: "plan.md" });
  assert.deepEqual(await run(configOf(root)), { repos: { root: { path: root, about: "", ci: "./ci" } } });
  const kept = await run(setupOf(root, "program/test"));
  assert.deepEqual(kept.loop, { ci: "./ci" });
  assert.equal(kept.roadmap, "plan.md");

  config({ repos: { alias: { path: "." } } });
  await assert.rejects(run(setupOf(root, "program/test")), /the name "root" and the path "\." go together/);
  config({ repos: { api: { path: "../other/product" } } });
  await assert.rejects(run(configOf(root)), /root .*product\) and api .*other\/product\) share the worktree folder/);
  const api = join(tmp, "api");
  mkdirSync(api);
  git(api, "init", "-q");
  config({ repos: { service: { path: "../api" }, billing: { path: "../payments/api" } } });
  await assert.rejects(run(setupOf(root, "program/collision")), /service .*\/api\) and billing .*payments\/api\) share the worktree folder/);
  assert.equal(git(root, "branch", "--list", "program/collision"), "");
} finally {
  mock.restoreAll();
  syncBuiltinESMExports();
  rmSync(tmp, { recursive: true, force: true });
}
