// GitHub for a scenario, as tests/support/github.mjs plays it. `bin/gh` passes the calls on, and this process answers them
// one at a time. It outlives the T3 server. With a Node of its own for each call, the longest scenario spent a sixth of its
// processor time on them.
//
// A call concerns the repository in its GH_REPO, or else the one of the origin of the folder it came from. The workflows
// call as the account `t3`. With TRIAL_LOGIN set, a person of that name does. Under the scenario's HOME, `github.json` has
// the issues, comments and pull requests of all repositories for the checks. A call that the fake does not know fails, and
// `unexpected-gh` names it.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { appendFileSync, renameSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { createServer } from "node:net";

// The doubles of the tests load what no call of `gh` needs here. The records, with the markers they are found by, belong to
// a played T3, and the trial has a real one.
const UNUSED = {
  effect: "export const Schema = {};",
  "./records.mjs": "export const vouch = () => {}, vouchIssue = () => {};",
  "../../workflows/src/github/markers.mjs": "export const markerLine = () => '';",
};
registerHooks({ resolve: (name, context, next) =>
  Object.hasOwn(UNUSED, name) ? { url: `data:text/javascript,${UNUSED[name]}`, shortCircuit: true } : next(name, context) });
const { HOME } = process.env; // the scenario's, which the doubles replace for a test
const { fakeGitHub } = await import("../support/github.mjs");
const { commands, git } = await import("../support/runtime.mjs");
process.env.HOME = HOME;

const SITE = "https://github.com";
let saved = "{}";
// The checks read a file while the next call is answered.
const publish = (name, text) => {
  writeFileSync(`${HOME}/${name}.new`, text);
  renameSync(`${HOME}/${name}.new`, `${HOME}/${name}`);
};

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
const played = (hub, origin, args, go) => {
  if (args[0] === "api" && args[1] !== "graphql") return numbered(hub, args[1]);
  if (args.some((a) => a.includes("trusted-users.toml"))) return { data: { repository: { object: trusted(origin) } } };
  if (args.some((a) => a.includes("node(id: $id)"))) return { data: { node: node(hub, args.find((a) => a.startsWith("id=")).slice(3)) } };
  return go();
};

// `{ code, said }` of the call.
const call = (cwd, repo, login, args) => {
  try {
    const origin = execFileSync("git", ["remote", "get-url", "origin"], { cwd, encoding: "utf8", stdio: "pipe" }).trim();
    const hub = fakeGitHub(`${SITE}/${repo || /([^/]+\/[^/]+)\.git$/.exec(origin)[1]}`);
    const { issues = [], pulls = [] } = JSON.parse(saved);
    for (const issue of issues) hub.written.push(...hub.issue(issue.url, issue).comments);
    hub.pulls.push(...pulls);
    hub.on = (_, go) => played(hub, origin, args, go);
    const reply = commands.gh(args, { cwd });
    if (hub.issues.has(undefined)) throw new Error("a query the fake does not know");
    if (login) {
      const [kind, op] = args;
      assert.ok(kind === "issue" && ["create", "comment"].includes(op), "a person opens issues and comments on them");
      Object.assign(op === "create" ? hub.issues.get(reply) : hub.written.at(-1), { author: { login }, viewerDidAuthor: false });
    }
    saved = JSON.stringify({ issues: [...hub.issues.values()], pulls: hub.pulls });
    publish("github.json", saved);
    return { code: 0, said: typeof reply === "string" ? reply : JSON.stringify(reply) };
  } catch (error) {
    const said = `gh ${args.join(" ").slice(0, 300)} in ${cwd}: ${error.message.split("\n")[0]}`;
    appendFileSync(HOME + "/unexpected-gh", said + "\n");
    return { code: 1, said };
  }
};

// A call has its number of arguments, the folder, GH_REPO, TRIAL_LOGIN and the arguments, each with a NUL behind it.
const github = createServer((caller) => {
  let sent = Buffer.alloc(0);
  caller.on("error", () => {}); // it went away before its answer
  caller.on("data", (chunk) => {
    sent = Buffer.concat([sent, chunk]);
    const [count, cwd, repo, login, ...args] = sent.toString().split("\0").slice(0, -1);
    if (sent.at(-1) !== 0 || args.length !== Number(count)) return;
    const { code, said } = call(cwd, repo, login, args);
    caller.end(`${code}\n${said}\n`);
  });
}).listen(0, "127.0.0.1", () => publish("github-port", String(github.address().port)));
