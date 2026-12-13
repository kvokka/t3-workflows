// A hook may change the index even when it exits successfully.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { git } from "./test-runtime.mjs";

const { commitEvidence, evidence } = await import("./program-evidence.mjs");
const dir = process.env.HOME = mkdtempSync(join(tmpdir(), "qa-hook-"));
const folder = join(dir, "o", "demo");
const hooks = join(dir, "hooks");
try {
  mkdirSync(folder, { recursive: true });
  mkdirSync(hooks);
  process.env.GIT_CONFIG_GLOBAL = join(dir, ".gitconfig");
  git(dir, "config", "--global", "core.hooksPath", hooks);
  git(dir, "config", "--global", "user.name", "Test");
  git(dir, "config", "--global", "user.email", "test@example.org");
  const shot = "capture.txt";
  writeFileSync(join(folder, shot), "seen\n");
  writeFileSync(join(folder, "second.txt"), "second");
  const hashes = await evidence(folder, [{ shot, bytes: 5 }, { shot: "second.txt", bytes: 6 }], true).run();
  for (const change of [
    "echo unrelated > report.txt && git add report.txt",
    "echo edited > capture.txt && git add capture.txt",
    "git rm -qf capture.txt",
    "rm capture.txt && ln -s other capture.txt && git add capture.txt",
    "git update-index --chmod=+x capture.txt",
  ]) {
    writeFileSync(join(hooks, "pre-commit"), "#!/bin/sh\n" + change + "\n", { mode: 0o755 });
    await assert.rejects(commitEvidence("run", folder, hashes, "qa/demo/m1").run(), /Git changed QA evidence/, change);
    assert.equal(readFileSync(join(folder, shot), "utf8"), "seen\n");
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
