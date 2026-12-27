// What a checkout can still hold when its folder is about to go, though Git calls it clean.
import assert from "node:assert/strict";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { sandbox } from "../support/repos.mjs";
import { git } from "../support/runtime.mjs";

const { beforeRemoval } = await import("../../workflows/src/git/obstacles.mjs");
const { repo, cleanup } = sandbox("removal");
after(cleanup);

test("a bare repository in a folder that also holds files of the project keeps its checkout until its commits have gone", async () => {
  const shop = repo("shop", { files: { "cache/.gitignore": "*\n!.gitignore\n" } }), cache = join(shop, "cache");
  await beforeRemoval(shop);
  git(cache, "init", "-q", "--bare");
  writeFileSync(join(cache, "tree"), "");
  git(cache, "update-ref", "refs/heads/main", git(cache, "commit-tree", "-m", "docs: mine", git(cache, "hash-object", "-w", "-t", "tree", join(cache, "tree"))));
  assert.equal(git(shop, "status", "--porcelain"), "");
  await assert.rejects(beforeRemoval(shop), /^Error: cache in \S+ is a repository that can have work of its own$/);
  for (const name of ["HEAD", "objects"]) rmSync(join(cache, name), { recursive: true });
  await beforeRemoval(shop);
});
