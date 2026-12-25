// Evidence is published as it was captured: a Git hook may change the index even when it exits successfully.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { sandbox } from "../support/repos.mjs";
import { git } from "../support/runtime.mjs";

const { commitEvidence } = await import("../../workflows/src/evidence/publish.mjs");
const { evidence } = await import("../../workflows/src/program/qa.mjs");
const { dir, repo, cleanup } = sandbox("evidence");
after(cleanup);
const project = repo("shop");
const folder = join(dir, "captured");
const hooks = join(dir, "hooks");
mkdirSync(folder, { recursive: true });
mkdirSync(hooks);
git(dir, "config", "--global", "core.hooksPath", hooks);
const shot = "capture.txt";
writeFileSync(join(folder, shot), "seen\n");
writeFileSync(join(folder, "second.txt"), "second");
const hashes = await evidence(folder, [{ shot, bytes: 5 }, { shot: "second.txt", bytes: 6 }]).run();

test("evidence is committed by the author of the project, also where Git knows none for other repositories", async () => {
  rmSync(join(hooks, "pre-commit"), { force: true });
  git(dir, "config", "--global", "--remove-section", "user");
  try {
    git(project, "config", "user.name", "Owner of the shop");
    git(project, "config", "user.email", "owner@example.org");
    const { path, head } = await commitEvidence("run", project, folder, hashes, "qa/demo/m1").run();
    assert.equal(git(path, "log", "-1", "--format=%an <%ae>", head), "Owner of the shop <owner@example.org>");
  } finally {
    git(dir, "config", "--global", "user.name", "t");
    git(dir, "config", "--global", "user.email", "t@example.org");
  }
});

test("a comparison of texts passes the hooks that tidy up a text, and the capture stays as it was", async () => {
  writeFileSync(join(hooks, "pre-commit"), "#!/bin/sh\nsed -i -e 's/[[:space:]]*$//' -e :a -e '/^\\n*$/{$d;N;ba' -e '}' before.txt && git add before.txt\n", { mode: 0o755 });
  const text = "id  total\t\n\n 1  12.50 \r\n}\n\n";
  writeFileSync(join(folder, "before.txt"), text);
  const pair = await evidence(folder, [{ shot: "before.txt", bytes: text.length }]).run();
  await assert.rejects(commitEvidence("run", project, folder, pair, "shots/demo").run(), /Git changed evidence/);
  const { path, head } = await commitEvidence("run", project, folder, pair, "shots/demo", { tidy: true }).run();
  assert.equal(execFileSync("git", ["-C", path, "show", `${head}:before.txt`], { encoding: "utf8" }), "id  total\n\n 1  12.50\n}\n");
  assert.equal(readFileSync(join(folder, "before.txt"), "utf8"), text);
});

for (const change of [
  "echo unrelated > report.txt && git add report.txt",
  "echo edited > capture.txt && git add capture.txt",
  "git rm -qf capture.txt",
  "rm capture.txt && ln -s other capture.txt && git add capture.txt",
  "git update-index --chmod=+x capture.txt",
]) {
  test(`a commit hook that runs \`${change}\` and exits well stops the evidence commit, and the capture stays as it was`, async () => {
    writeFileSync(join(hooks, "pre-commit"), "#!/bin/sh\n" + change + "\n", { mode: 0o755 });
    await assert.rejects(commitEvidence("run", project, folder, hashes, "qa/demo/m1").run(), /Git changed evidence/, change);
    assert.equal(readFileSync(join(folder, shot), "utf8"), "seen\n");
  });
}
