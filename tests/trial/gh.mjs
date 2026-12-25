// `gh` on the trial's PATH: GitHub as tests/support/github.mjs plays it, for the repository in GH_REPO or else the one of
// the origin of the folder it is called in. Issues, comments and pull requests of all repositories live in one file under
// the trial's HOME, which the caller locks. A call the fake does not know is recorded there too and fails.
//
// The workflows call it as the account `t3`. With TRIAL_LOGIN set, a person of that name makes the call.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";

// The doubles of the tests load what no call of `gh` needs here. Loading Effect takes four fifths of the time of a call.
// The records, with the markers they are found by, belong to a played T3, and the trial has a real one.
const UNUSED = {
  effect: "export const Schema = {};",
  "./records.mjs": "export const vouch = () => {}, vouchIssue = () => {};",
  "../../workflows/src/github/markers.mjs": "export const markerLine = () => '';",
};
registerHooks({ resolve: (name, context, next) =>
  Object.hasOwn(UNUSED, name) ? { url: `data:text/javascript,${UNUSED[name]}`, shortCircuit: true } : next(name, context) });
const { fakeGitHub } = await import("../support/github.mjs");
const { commands, git } = await import("../support/runtime.mjs");

const { HOME, GH_REPO, TRIAL_LOGIN: login } = process.env;
const SITE = "https://github.com";
const store = HOME + "/github.json";
const args = process.argv.slice(2);
const cwd = process.cwd();

// The list of trusted users as the default branch of the origin has it.
const trusted = (origin) => {
  try {
    return { text: git(origin, "show", "HEAD:engineering/trusted-users.toml"), isTruncated: false };
  } catch {
    return null;
  }
};
// A comment by the number its webhook names, as the REST interface shows it, and by its id, as GraphQL does.
const numbered = (hub, address) => {
  const [, repo, id] = /^repos\/(.+)\/issues\/comments\/(\d+)$/.exec(address) ?? assert.fail(`unexpected gh api ${address}`);
  assert.ok(hub.written.some((c) => c.id === id && c.url.startsWith(`${SITE}/${repo}/`)), `no comment ${id} in ${repo}`);
  return { id: Number(id), node_id: id };
};
const node = (hub, id) => {
  const { url, body, createdAt, lastEditedAt, author } = hub.written.find((c) => c.id === id) ?? assert.fail(`no comment ${id}`);
  return { databaseId: Number(id), url, body, createdAt, lastEditedAt, author, issue: { url: url.split("#")[0] }, pullRequest: null,
    userContentEdits: { totalCount: 0 } };
};
const played = (hub, origin, go) => {
  if (args[0] === "api" && args[1] !== "graphql") return numbered(hub, args[1]);
  if (args.some((a) => a.includes("trusted-users.toml"))) return { data: { repository: { object: trusted(origin) } } };
  if (args.some((a) => a.includes("node(id: $id)"))) return { data: { node: node(hub, args.find((a) => a.startsWith("id=")).slice(3)) } };
  return go();
};

try {
  const origin = execFileSync("git", ["remote", "get-url", "origin"], { cwd, encoding: "utf8", stdio: "pipe" }).trim();
  const hub = fakeGitHub(`${SITE}/${GH_REPO ?? /([^/]+\/[^/]+)\.git$/.exec(origin)[1]}`);
  const saved = JSON.parse(readFileSync(store, "utf8") || "{}");
  for (const issue of saved.issues ?? []) hub.written.push(...hub.issue(issue.url, issue).comments);
  hub.pulls.push(...saved.pulls ?? []);
  hub.on = (_, go) => played(hub, origin, go);
  const reply = commands.gh(args, { cwd });
  if (hub.issues.has(undefined)) throw new Error("a query the fake does not know");
  if (login) {
    const [kind, op] = args;
    assert.ok(kind === "issue" && ["create", "comment"].includes(op), "a person opens issues and comments on them");
    Object.assign(op === "create" ? hub.issues.get(reply) : hub.written.at(-1), { author: { login }, viewerDidAuthor: false });
  }
  writeFileSync(store, JSON.stringify({ issues: [...hub.issues.values()], pulls: hub.pulls }));
  console.log(typeof reply === "string" ? reply : JSON.stringify(reply));
} catch (error) {
  const said = `gh ${args.join(" ").slice(0, 300)} in ${cwd}: ${error.message.split("\n")[0]}`;
  appendFileSync(HOME + "/unexpected-gh", said + "\n");
  console.error(said);
  process.exit(1);
}
