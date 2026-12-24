// A hook may change the index even when it exits successfully.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { git } from "../support/runtime.mjs";
import { sandbox } from "../support/repos.mjs";

const { commitEvidence, evidence } = await import("../../workflows/src/program/evidence.mjs");
const { dir, cleanup } = sandbox("qa-hook");
after(cleanup);
const folder = join(dir, "o", "demo");
const hooks = join(dir, "hooks");
mkdirSync(folder, { recursive: true });
mkdirSync(hooks);
git(dir, "config", "--global", "core.hooksPath", hooks);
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
  test(`a commit hook that runs \`${change}\` and exits well stops the evidence commit, and the capture stays as it was`, async () => {
    writeFileSync(join(hooks, "pre-commit"), "#!/bin/sh\n" + change + "\n", { mode: 0o755 });
    await assert.rejects(commitEvidence("run", folder, hashes, "qa/demo/m1").run(), /Git changed evidence/, change);
    assert.equal(readFileSync(join(folder, shot), "utf8"), "seen\n");
  });
}
