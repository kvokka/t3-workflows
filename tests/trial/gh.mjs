// `gh` on the trial's PATH: GitHub as tests/support/github.mjs plays it, for the repository `o/<name>` of the origin of
// the folder it is called in. Issues, comments and pull requests of all repositories live in one file under the trial's
// HOME, which the caller locks. A call the fake does not know is recorded there too and fails.
//
// The workflows call it as the account `t3`. With TRIAL_LOGIN set, a person of that name makes the call.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { basename } from "node:path";

// The doubles share a module with the tests that decode by Effect. No call of `gh` does, and loading it takes four
// fifths of the time of one.
registerHooks({ resolve: (name, context, next) =>
  name === "effect" ? { url: "data:text/javascript,export const Schema = {};", shortCircuit: true } : next(name, context) });
const { fakeGitHub } = await import("../support/github.mjs");
const { commands, git } = await import("../support/runtime.mjs");

const { HOME, TRIAL_LOGIN: login } = process.env;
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
// A comment by the number its webhook names, as the REST interface shows it.
const comment = (hub, address) => {
  const [, repo, id] = /^repos\/(.+)\/issues\/comments\/(\d+)$/.exec(address) ?? assert.fail(`unexpected gh api ${address}`);
  const said = hub.written.find((c) => c.id === id && c.url.startsWith(`https://github.com/${repo}/`)) ?? assert.fail(`no comment ${id} in ${repo}`);
  return { id: Number(id), node_id: id, html_url: said.url, body: said.body, user: said.author, created_at: said.createdAt, updated_at: said.lastEditedAt ?? said.createdAt };
};

try {
  const origin = execFileSync("git", ["remote", "get-url", "origin"], { cwd, encoding: "utf8", stdio: "pipe" }).trim();
  const hub = fakeGitHub("https://github.com/o/" + basename(origin, ".git"));
  const saved = JSON.parse(readFileSync(store, "utf8") || "{}");
  for (const issue of saved.issues ?? []) hub.written.push(...hub.issue(issue.url, issue).comments);
  hub.pulls.push(...saved.pulls ?? []);
  hub.on = (_, go) => args[0] === "api" && args[1] !== "graphql" ? comment(hub, args[1])
    : args.some((a) => a.includes("trusted-users.toml")) ? { data: { repository: { object: trusted(origin) } } } : go();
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
