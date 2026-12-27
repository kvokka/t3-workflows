// The map of a product's repositories, engineering/platform.toml, and the local copies a run works in.
import assert from "node:assert/strict";
import { cpSync, mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { mapOf, sandbox } from "../support/repos.mjs";
import { git } from "../support/runtime.mjs";

const { configOf } = await import("../../workflows/src/epic/config.mjs");
const { basePair, basesFrom, selectProjects } = await import("../../workflows/src/program/bases.mjs");
const { membersAt, nameOf, projectsAt } = await import("../../workflows/src/project/platform.mjs");
const { worktreePath } = await import("../../workflows/src/runs/worktrees.mjs");
const MAP = "engineering/platform.toml";
const head = (path) => git(path, "rev-parse", "HEAD");

// The platform `o/shop` with the text `map`, no file for undefined, beside its copies of `o/api` and `o/web`.
const product = (t, map) => {
  const { dir, repo, cleanup } = sandbox("platform");
  t.after(cleanup);
  const shop = repo("shop", { files: map === undefined ? {} : { [MAP]: map } });
  const commit = (text) => {
    mkdirSync(join(shop, "engineering"), { recursive: true });
    writeFileSync(join(shop, MAP), text);
    git(shop, "add", ".");
    git(shop, "commit", "-qm", "map");
  };
  return { dir, repo, shop, commit, api: repo("api"), web: repo("web") };
};
const names = (members) => Object.keys(members);

test("the map of a commit names the members, each with its local copy and its repository, and an edit nobody committed counts for nothing", async (t) => {
  const { api, commit, shop, web } = product(t, mapOf("api", "web"));
  const first = head(shop);
  assert.deepEqual(await membersAt(shop), {
    commit: first, members: { api: { path: api, repository: "o/api" }, web: { path: web, repository: "o/web" } },
  });
  commit(mapOf("web"));
  writeFileSync(join(shop, MAP), mapOf("draft"));
  assert.deepEqual(names((await membersAt(shop)).members), ["web"]);
  assert.deepEqual(names((await membersAt(shop, first)).members), ["api", "web"]);
});

test("a link to the platform leads to the neighbours of the platform itself", async (t) => {
  const { api, dir, repo, shop } = product(t, mapOf("api"));
  mkdirSync(join(dir, "work"));
  symlinkSync(shop, join(dir, "work/shop"));
  repo("../work/api");
  symlinkSync(shop, join(dir, "work/web"));
  assert.equal(await worktreePath(join(dir, "work/web"), "epic/one", true).run(), await worktreePath(shop, "epic/one").run());
  for (const members of [(await membersAt(join(dir, "work/shop"))).members, await projectsAt(join(dir, "work/shop"))]) assert.equal(members.api.path, api);
});

test("the folder of the copies starts at the folder of the map, a copy has the name of its repository, and its short name is free", async (t) => {
  const { commit, repo, shop } = product(t);
  const path = repo("shop/services/product-api");
  commit('repositoriesPath = "../services"\n\n[repositories]\nbackend = "services/product-api"\n');
  assert.deepEqual((await membersAt(shop)).members, { backend: { path, repository: "services/product-api" } });
});

test("a repository without a map stands alone, which is no epic", async (t) => {
  const { commit, shop } = product(t);
  assert.deepEqual(await membersAt(shop), { members: {}, commit: head(shop) });
  await assert.rejects(membersAt(shop, "HEAD", { required: true }), /has no engineering\/platform\.toml.*an epic needs the map/);
  for (const map of ["", "[repositories]\n", 'repositoriesPath = "../.."\n']) {
    commit(map);
    assert.deepEqual((await membersAt(shop)).members, {});
    await assert.rejects(membersAt(shop, "HEAD", { required: true }), /names no repository.*review-loop/);
    const pair = basePair("platform", { head: head(shop), path: "." });
    const { repos } = await selectProjects(shop, "program/p", basesFrom("program/p", [`<!-- t3 program p bases ${pair} -->`]), undefined, { localOnly: true });
    assert.deepEqual(repos, {});
  }
});

test("a map that cannot work is refused with the entry at fault", async (t) => {
  const { commit, shop } = product(t);
  const listed = (...lines) => `repositoriesPath = "../.."\n\n[repositories]\n${lines.join("\n")}\n`;
  for (const [map, message] of [
    ["[repositories", /does not parse/],
    ['repositoriesPath = "../.."\n[repositores]\napi = "o/api"\n', /unknown key repositores\. The keys are repositoriesPath and the table \[repositories\]/],
    ['repositoryPath = "../.."\n[repositories]\napi = "o/api"\n', /unknown key repositoryPath/],
    ['repositoriesPath = "../.."\nrepositories = ["o/api"]\n', /repositories must be a table/],
    ['repositoriesPath = "../.."\nrepositories = "o/api"\n', /repositories must be a table/],
    ['repositoriesPath = "../.."\nrepositories = 2026-01-02\n', /repositories must be a table/],
    ['repositoriesPath = "../.."\n[[repositories]]\napi = "o/api"\n', /repositories must be a table/],
    ['[repositories]\nrepositoriesPath = "../.."\napi = "o/api"\n', /put repositoriesPath before the table \[repositories\]/],
    ['[repositories]\napi = "o/api"\n', /set repositoriesPath/],
    ...['" "', "7", '"/srv/o"', '"~/o"', '"..\\u0000"'].map((path) => [`repositoriesPath = ${path}\n[repositories]\napi = "o/api"\n`, /repositoriesPath must be a path relative to engineering\//]),
    [listed('"my api" = "o/api"'), /invalid repository name "my api"/],
    [listed('-api = "o/api"'), /invalid repository name "-api"/],
    [listed('platform = "o/api"'), /the name "platform" is taken/],
    [listed('Platform = "o/api"'), /the name "Platform" is taken/],
    [listed('api = "o/api"', 'API = "o/web"'), /the name "API" is taken/],
    [listed('my-api = "o/api"', 'my_api = "o/web"'), /more than one repository sets STAND_REPO_MY_API/],
    [listed('api = "o/api"', 'client = "O/API"'), /api and client are the same repository, O\/API/],
    [listed('self = "o/shop"'), /platform and self are the same repository, o\/shop/],
    ...['"https://github.com/o/api"', '"api"', '"my_org/api"', '"o/.."', "7", '{ path = "../api" }'].map((name) =>
      [listed(`api = ${name}`), /api must be named owner\/repository/]),
  ]) {
    commit(map);
    // An epic reads the map in its first step, a program in the one that finds its repositories.
    for (const read of [() => membersAt(shop), () => configOf(shop).run(), () => selectProjects(shop, "program/p", {}, undefined, { localOnly: true })])
      await assert.rejects(read(), message, map);
  }
});

test("a link in place of the map is refused, for it would read as a map of its own", async (t) => {
  const { shop } = product(t, mapOf("api"));
  rmSync(join(shop, MAP));
  symlinkSync("../elsewhere.toml", join(shop, MAP));
  git(shop, "add", ".");
  git(shop, "commit", "-qm", "link");
  await assert.rejects(membersAt(shop), /The map of the repositories needs a regular file/);
});

test("a member without a local copy is refused with the place to clone it to", async (t) => {
  const { api, shop } = product(t, mapOf("api", "web"));
  rmSync(api, { recursive: true });
  await assert.rejects(membersAt(shop), (error) => error.message.includes(`api has no local copy at ${api}. Clone o/api there`));
});

test("a folder that is no copy of the member's repository is refused", async (t) => {
  const { api, shop } = product(t, mapOf("api"));
  git(api, "remote", "set-url", "origin", "git@github.com:someone/api.git");
  await assert.rejects(membersAt(shop), /is a copy of someone\/api, not of o\/api/);
  git(api, "remote", "set-url", "origin", "git@github.com:O/API.git");
  assert.deepEqual(names((await membersAt(shop)).members), ["api"]);
  git(api, "remote", "remove", "origin");
  await assert.rejects(membersAt(shop), /is a copy of no repository on GitHub/);
  rmSync(join(api, ".git"), { recursive: true });
  await assert.rejects(membersAt(shop), /not a git repository/);
});

test("two members, or a member and the platform, never share a checkout or a folder name", async (t) => {
  const { commit, dir, repo, shop, api } = product(t);
  const refused = async (lines, message) => {
    commit(`repositoriesPath = "../.."\n\n[repositories]\n${lines.join("\n")}\n`);
    await assert.rejects(membersAt(shop), message);
  };
  await refused(['api = "o/api"', 'client = "p/api"'], /client and api share/);
  git(shop, "remote", "set-url", "origin", "https://github.com/o/renamed.git");
  await refused(['self = "o/shop"'], /self and platform share/);
  git(api, "worktree", "add", "-q", join(dir, "o/feature"));
  await refused(['api = "o/api"', 'feature = "o/feature"'], /feature and api share/);
  // The runs name a worktree after the folder of its repository.
  cpSync(repo("other/shop"), join(dir, "o/elsewhere/shop"), { recursive: true });
  symlinkSync(join(dir, "o/elsewhere/shop"), join(dir, "o/twin"));
  await refused(['twin = "o/twin"'], /twin and platform share/);
});

test("a copy reached over a link has its real path", async (t) => {
  const { dir, repo, shop } = product(t, mapOf("linked"));
  const path = repo("elsewhere/linked");
  git(path, "remote", "set-url", "origin", "https://github.com/o/linked");
  symlinkSync(path, join(dir, "o", "linked"));
  assert.equal((await membersAt(shop)).members.linked.path, realpathSync(path));
});

test("every repository of a run starts at the commit its base names there, and a base one of them lacks is refused", async (t) => {
  const { api, shop } = product(t, mapOf("api"));
  git(shop, "branch", "stable");
  await assert.rejects(projectsAt(shop, "stable"), (error) => error.message === `the base "stable" names no commit in ${api}`);
  git(api, "branch", "stable");
  const stable = head(api);
  git(api, "commit", "-qm", "later", "--allow-empty");
  assert.deepEqual(await projectsAt(shop, "stable"), {
    platform: { path: shop, base: head(shop) }, api: { path: api, repository: "o/api", base: stable },
  });
});

test("the name of a repository is the end of any address of it", () => {
  for (const address of ["https://github.com/o/shop.git\n", "https://github.com/o/shop/", "git@github.com:o/shop.git", "ssh://git@github.com/o/shop.git/", "/srv/o/shop.git"])
    assert.equal(nameOf(address), "o/shop", address);
});
