// Whose text on GitHub counts: the list of trusted users, and the request an issue makes.
import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { fakeGitHub } from "../support/github.mjs";
import { sandbox } from "../support/repos.mjs";
import { commands } from "../support/runtime.mjs";

const { trustedIn, wroteAlone } = await import("../../workflows/src/github/trust.mjs");
const { readRequest, untrusted } = await import("../../workflows/src/github/issues.mjs");
const { dir, cleanup } = sandbox("trust");
after(cleanup);

// The project's list on GitHub, as the text of its file, null without one, and the list of the person who runs the
// workflows, undefined without one. What is asked of `trusted` is answered by login.
const folder = join(dir, ".config", "engineering-principles");
const lists = async (project, personal, repository) => {
  rmSync(folder, { recursive: true, force: true });
  if (personal !== undefined) {
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "trusted-users.toml"), personal);
  }
  let asked;
  commands.gh = (args, { cwd }) => {
    asked = { cwd, line: args.join(" ") };
    return { data: { repository: repository === undefined ? { object: project === null ? null : { text: project, isTruncated: false } } : repository } };
  };
  const trusted = await trustedIn("/repo").run();
  assert.equal(asked.cwd, "/repo");
  assert.match(asked.line, /"HEAD:engineering\/trusted-users\.toml"/); // the default branch: a pull request cannot add its author
  return (...logins) => logins.filter(trusted);
};

test("the project's list on its default branch decides, in any letter case, and the personal list adds nobody to it", async () => {
  const trusted = await lists('github = ["Owner", "owner-agent"]', 'github = ["friend"]');
  assert.deepEqual(trusted("owner", "OWNER", "Owner-Agent", "friend", "own", "", null, undefined), ["owner", "OWNER", "Owner-Agent"]);
});

test("a project without a list takes the personal one", async () => {
  assert.deepEqual((await lists(null, 'github = ["Friend"]'))("friend", "owner"), ["friend"]);
});

test("a project whose list is empty trusts nobody, also beside a personal one", async () => {
  for (const empty of ["github = []", ""]) assert.deepEqual((await lists(empty, 'github = ["friend"]'))("friend", "owner"), []);
});

test("without either list nobody is trusted", async () => {
  assert.deepEqual((await lists(null))("owner", "", undefined), []);
});

test("a list that cannot be read as one is an error, never an empty list", async () => {
  for (const [bad, message] of [['github = ["owner"', /does not parse/], ['github = "owner"', /must be a list of usernames/], ['github = ["owner", 7]', /must be a list of usernames/],
    ['GitHub = ["owner"]', /unknown key GitHub\. The only key is github/]]) {
    await assert.rejects(lists(bad), (error) => message.test(error.message) && error.message.includes("engineering/trusted-users.toml of /repo"));
    await assert.rejects(lists(null, bad), (error) => message.test(error.message) && error.message.includes(folder));
  }
  await assert.rejects(lists(null, undefined, { object: { text: 'github = ["owner"]', isTruncated: true } }), /too long/);
  await assert.rejects(lists(null, 'github = ["owner"]', null), /shows no repository/);
});

test("a text counts as its author's only while nobody else edited it", () => {
  const trusted = (login) => login === "owner" || login === "friend";
  const [owner, friend, stranger] = ["owner", "friend", "stranger"].map((login) => ({ login }));
  for (const [text, expected] of [
    [{ author: owner, editor: null, lastEditedAt: null }, true],
    [{ author: owner, editor: owner, lastEditedAt: "now" }, true],
    [{ author: owner, editor: friend, lastEditedAt: "now" }, true],
    [{ author: owner, editor: stranger, lastEditedAt: "now" }, false],
    [{ author: owner, editor: null, lastEditedAt: "now" }, false],
    [{ author: stranger, editor: owner, lastEditedAt: "now" }, false],
    [{ author: null, editor: null, lastEditedAt: null }, false],
  ]) assert.equal(!!wroteAlone(trusted, text), expected, JSON.stringify(text));
});

test("an issue is a request only while trusted people wrote its title and its text; otherwise it names whose text it holds and gives none of it", async () => {
  const hub = fakeGitHub("https://github.com/o/shop");
  const url = `${hub.url}/issues/1`;
  const text = { title: "Export", body: "As a CSV file" };
  const request = (fields) => (hub.issue(url, { ...text, ...fields }), readRequest("/repo", url).run());
  assert.deepEqual(await request({}), { url, text: "Export\n\nAs a CSV file", by: "owner" });
  assert.equal((await request({ body: "" })).text, "Export");
  assert.equal((await request({ lastEditedAt: "now", editor: { login: "Owner" }, renamedBy: "owner" })).text, "Export\n\nAs a CSV file");
  for (const [fields, by] of [
    [{ author: { login: "stranger" } }, "stranger"],
    [{ author: null }, "a deleted account"],
    [{ lastEditedAt: "now", editor: { login: "stranger" } }, "stranger"],
    [{ lastEditedAt: "now", editor: null }, "a deleted account"],
    [{ renamedBy: "stranger" }, "stranger"],
  ]) {
    const read = await request(fields);
    assert.deepEqual(read, { url, text: null, by });
    assert.match(untrusted(read), new RegExp(`${by}, who is not on the list of trusted users`));
  }
});

test("an address that is no issue is an error", async () => {
  commands.gh = (args) => ({ data: args.join(" ").includes("trusted-users.toml") ? { repository: { object: null } } : { resource: null } });
  await assert.rejects(readRequest("/repo", "https://github.com/o/shop/pull/2").run(), /No issue at/);
});
