// A first milestone with no remote program branch. GitHub only supplies the repository URL.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import "./test-runtime.mjs";

const tmp = process.env.HOME = mkdtempSync(join(tmpdir(), "preview-"));
const root = join(tmp, "o", "paint");
const origin = root + ".git";
const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: "pipe" }).trim();
const { settle } = await import("./program-merge.mjs");
try {
  mkdirSync(root, { recursive: true });
  process.env.PATH = `${tmp}:${process.env.PATH}`;
  writeFileSync(join(tmp, "gh"), '#!/bin/sh\ntest "$1 $2" = "repo view" && echo https://github.com/o/paint', { mode: 0o755 });
  git("init", "-qb", "main");
  git("config", "user.name", "t");
  git("config", "user.email", "t@example.org");
  git("init", "--bare", "-q", origin);
  git("remote", "add", "origin", origin);
  git("commit", "-qm", "test: start", "--allow-empty");
  git("push", "origin", "main");
  const branch = "program/paint";
  const build = "milestone/paint-m1";
  git("branch", branch);
  git("switch", "-qc", build);
  const base = git("rev-parse", "HEAD");
  const ask = async (head, changed, dirty = false) => {
    const result = await settle({
      input: { root }, id: "paint", run: { id: "run" }, branch, n: 1, m: "m1", round: 0,
      issue: "issue", ticket: "ticket", milestone: { title: "Paint" }, shows: [], heads: [],
      stored: { branch: build, disposition: "stopped", repos: [{ repo: "root", path: root, head }] },
      setup: { places: { root }, repos: {} }, passed: false, fell: false,
      publish: () => Effect.succeed(""), status: () => Effect.void, end: () => Effect.succeed("stop"),
      asking: (_, spec, privateText) => Effect.sync(() => {
        assert.deepEqual(spec.choices.map((c) => c.value), changed && !dirty ? ["merge", "drop", "stop"] : ["drop", "stop"]);
        if (dirty) assert.match(privateText, /1 uncommitted paths/);
        if (dirty) assert.match(spec.facts.join("\n"), /Preview and merge require clean worktrees/);
        if (changed) {
          assert.ok(spec.facts.join("\n").includes(`https://github.com/o/paint/compare/${base}...${head}`));
          for (const sha of [base, head]) git("-C", origin, "cat-file", "-e", sha);
          assert.equal(git("-C", origin, "branch", "--list", branch), "");
        }
        return { value: { choice: "stop" } };
      }),
    }).run();
    assert.equal(result, "stop");
  };
  writeFileSync(join(root, "t3.json"), "{");
  await ask(base, false);
  writeFileSync(join(root, "t3.json"), "{}");
  git("add", ".");
  git("commit", "-qm", "test: add paint");
  await ask(git("rev-parse", "HEAD"), true);
  writeFileSync(join(root, "unfinished"), "edit");
  await ask(git("rev-parse", "HEAD"), true, true);
  assert.match(git("status", "--porcelain"), /unfinished/);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
