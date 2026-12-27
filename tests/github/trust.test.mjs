// Whose text on GitHub counts: the list of trusted users, and the request an issue makes.
import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { fakeGitHub } from "../support/github.mjs";
import { sandbox } from "../support/repos.mjs";
import { commands } from "../support/runtime.mjs";

const { strangerIn, trustedIn } = await import("../../workflows/src/github/trust.mjs");
const { readIssue, readRequest, untrusted } = await import("../../workflows/src/github/issues.mjs");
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
  const trusted = await trustedIn("/o/shop").run();
  assert.equal(asked.cwd, "/o/shop");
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
    await assert.rejects(lists(bad), (error) => message.test(error.message) && error.message.includes("engineering/trusted-users.toml of /o/shop"));
    await assert.rejects(lists(null, bad), (error) => message.test(error.message) && error.message.includes(folder));
  }
  await assert.rejects(lists(null, undefined, { object: { text: 'github = ["owner"]', isTruncated: true } }), /too long/);
  await assert.rejects(lists(null, 'github = ["owner"]', null), /shows no repository/);
});

test("a text counts only while trusted people alone wrote it, whoever edited it last, and GitHub shows its whole history", () => {
  const trusted = (login) => login === "owner" || login === "friend";
  const of = (login) => login && { login };
  const text = (author, editors, { more = false, edits = editors.map((login) => ({ editor: of(login) })) } = {}) => ({
    author: of(author), lastEditedAt: editors.length ? "now" : null, editor: of(editors.at(-1)) ?? null, userContentEdits: { nodes: edits, pageInfo: { hasNextPage: more } },
  });
  for (const [what, expected] of [
    [text("owner", []), null],
    [text("owner", ["owner", "friend", "owner"]), null],
    [text("owner", ["owner", "stranger"]), "stranger"],
    [text("owner", ["owner", "stranger", "owner"]), "stranger"], // the owner corrected a comma around the stranger's sentence
    [text("stranger", ["owner"]), "stranger"],
    [text(null, []), "somebody GitHub does not name"],
    [text("owner", ["owner", null, "owner"]), "somebody GitHub does not name"],
    [text("owner", ["owner"], { more: true }), "somebody GitHub does not name"],
    [text("owner", ["owner"], { edits: [] }), "somebody GitHub does not name"],
    [{ ...text("owner", ["owner"]), userContentEdits: null }, "somebody GitHub does not name"],
  ]) assert.equal(strangerIn(trusted, what), expected, JSON.stringify(what));
});

test("an issue is a request only while trusted people wrote all of its title and its text; otherwise it names whose text it holds and gives none of it", async () => {
  const hub = fakeGitHub("https://github.com/o/shop");
  const url = `${hub.url}/issues/1`;
  const text = { title: "Export", body: "As a CSV file" };
  const request = (fields) => (hub.issue(url, { ...text, ...fields }), readRequest("/o/shop", url).run());
  assert.deepEqual(await request({}), { url, text: "Export\n\nAs a CSV file", by: "owner", people: ["owner"] });
  assert.equal((await request({ body: "" })).text, "Export");
  assert.equal((await request({ lastEditedAt: "now", edits: ["Owner", "owner"], renames: ["owner"] })).text, "Export\n\nAs a CSV file");
  const nobody = "somebody GitHub does not name";
  for (const [fields, by] of [
    [{ author: { login: "stranger" } }, "stranger"],
    [{ author: null }, nobody],
    [{ lastEditedAt: "now", edits: ["stranger"] }, "stranger"],
    [{ lastEditedAt: "now", edits: ["stranger", "owner"] }, "stranger"],
    [{ lastEditedAt: "now", edits: [null, "owner"] }, nobody],
    [{ lastEditedAt: "now", edits: ["owner"], cut: true }, nobody],
    [{ renames: ["stranger"] }, "stranger"],
    [{ renames: ["stranger", "owner"] }, "stranger"],
  ]) {
    const read = await request(fields);
    assert.deepEqual(read, { url, text: null, by });
    assert.match(untrusted(read), new RegExp(`${by}, who is not on the list of trusted users`));
  }
});

test("the list, the issue and every call belong to the repository of the checkout's origin, whatever gh would choose", async () => {
  const hub = fakeGitHub("https://github.com/o/shop");
  const asked = [];
  // A query by the address of an issue names its repository itself.
  hub.on = (args, go, { env }) => (asked.push(env?.GH_REPO ?? args.find((arg) => arg.startsWith("url="))?.split("/").slice(3, 5).join("/")), go());
  const url = `${hub.url}/issues/1`;
  await readRequest("/o/shop", url).run();
  assert.deepEqual(new Set(asked), new Set(["o/shop"]));
  asked.length = 0;
  for (const other of ["https://github.com/o/api/issues/1", "https://github.com/o/shop-two/issues/1", "https://github.com/o/shop/pull/1", "1"])
    for (const read of [readRequest, readIssue]) await assert.rejects(read("/o/shop", other).run(), /is no issue of o\/shop, the origin of \/o\/shop/);
  assert.ok(!hub.calls.some((line) => line.includes("url=") && !line.includes(url)), "another repository's issue was read");
});

test("an address that is no issue is an error", async () => {
  commands.gh = (args) => ({ data: args.join(" ").includes("trusted-users.toml") ? { repository: { object: null } } : { resource: null } });
  await assert.rejects(readRequest("/o/shop", "https://github.com/o/shop/issues/2").run(), /No issue at/);
});
