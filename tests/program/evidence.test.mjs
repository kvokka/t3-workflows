// Evidence is published as it was captured: a Git hook may change the index even when it exits successfully.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, beforeEach, test } from "node:test";
import { sandbox } from "../support/repos.mjs";
import { git } from "../support/runtime.mjs";

const { inspectPair } = await import("../../workflows/src/evidence/comparison.mjs");
const { commitEvidence, publishComparisons } = await import("../../workflows/src/evidence/publish.mjs");
const { evidence } = await import("../../workflows/src/program/qa.mjs");
const { dir, repo, cleanup } = sandbox("evidence");
after(cleanup);
const project = repo("shop");
const folder = join(dir, "captured");
const hooks = join(dir, "hooks");
mkdirSync(folder, { recursive: true });
mkdirSync(hooks);
git(dir, "config", "--global", "core.hooksPath", hooks);
beforeEach(() => rmSync(join(hooks, "pre-commit"), { force: true }));
const shot = "capture.txt";
writeFileSync(join(folder, shot), "seen\n");
writeFileSync(join(folder, "second.txt"), "second");
const hashes = await evidence(folder, [{ shot, bytes: 5 }, { shot: "second.txt", bytes: 6 }]).run();

test("evidence is committed by the author of the project, also where Git knows none for other repositories", async () => {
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

test("an approved comparison is published byte for byte, and one that a hook would tidy up is left out with the reason", async () => {
  git(dir, "init", "-q", "--bare", "origin.git");
  git(project, "remote", "set-url", "origin", join(dir, "origin.git"));
  const base = git(project, "rev-parse", "HEAD");
  git(project, "commit", "-qm", "fix: cut spaces", "--allow-empty");
  const head = git(project, "rev-parse", "HEAD");
  const pair = { base, head, format: "txt", description: "Spaces at the end of a line are gone" };
  // The task removes the very spaces that common hooks remove.
  const texts = { "before.txt": "word \n\n", "after.txt": "word\n" };
  const captured = join(dir, "pair");
  mkdirSync(captured);
  for (const [file, text] of Object.entries(texts)) writeFileSync(join(captured, file), text);
  const comparison = await inspectPair(captured, pair, base, head).run();
  const publish = (run) => publishComparisons(run, "demo", [{ repo: "platform", path: project, head, comparison }]).run();
  const { published, refused } = await publish("plain");
  assert.deepEqual(refused, []);
  const tip = git(project, "ls-remote", "origin", "refs/heads/shots/demo/plain").split("\t")[0];
  assert.equal(tip, published.platform.sha);
  for (const [file, text] of Object.entries(texts))
    assert.equal(execFileSync("git", ["-C", join(dir, "origin.git"), "show", `${tip}:${file}`], { encoding: "utf8" }), text);
  writeFileSync(join(hooks, "pre-commit"), "#!/bin/sh\nsed -i -e 's/[[:space:]]*$//' -e :a -e '/^\\n*$/{$d;N;ba' -e '}' before.txt && git add before.txt\n", { mode: 0o755 });
  const left = await publish("tidied");
  assert.deepEqual(Object.keys(left.published), []);
  assert.match(left.refused.join(), /^`platform`: Comparison withheld, since a Git hook or setting changes its files\. Inspect .*run=tidied/);
  assert.equal(git(project, "ls-remote", "origin", "refs/heads/shots/demo/tidied"), "");
  for (const [file, text] of Object.entries(texts)) assert.equal(readFileSync(join(captured, file), "utf8"), text);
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
