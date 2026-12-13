// Program and epic delivery through local origins and a GitHub stand-in. Replay from the failed step.
import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { mock } from "node:test";
import { fakeStep, records } from "./test-runtime.mjs";

const tmp = mkdtempSync(join(tmpdir(), "pulls-"));
process.env.HOME = tmp;
const { execFile, execFileSync } = childProcess;
const git = (cwd, ...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.org", ...args],
  { cwd, encoding: "utf8", stdio: "pipe" }).trim();
const journal = new Map();
T3.step = fakeStep((name, _, body) => journal.has(name) ? Effect.succeed(journal.get(name)) : Effect.map(body, (x) => (journal.set(name, x), x)));
T3.agent = { try: () => Effect.succeed({ outcome: "done", value: { done: "built", owner: [], details: "details" } }) };

const paths = {}, origins = {};
const issue = "https://github.com/o/root/issues/1";
let comments = [];
let branch, fail, pulls, writes, statuses, reports;
mock.method(childProcess, "execFile", (file, args, { cwd, ...options }, done) => {
  if (file === "git") return execFile(file, args, { cwd, ...options }, done);
  assert.equal(file, "gh");
  const repo = basename(cwd);
  const url = `https://github.com/o/${repo}`;
  const target = { id: repo, url, defaultBranchRef: { name: "main" } };
  const send = (data) => done(null, typeof data === "string" ? data : JSON.stringify(data), "");
  const op = args.slice(0, 2).join(" ");
  if (op === "repo view") return send(target);
  if (op === "issue view") return send({ subIssues: { nodes: [] } });
  if (op === "issue comment") {
    reports.push(args.at(-1));
    return send("comment");
  }
  if (op === "api graphql") {
    const line = args.join(" ");
    if (line.includes("setIssueStatus")) statuses++;
    return send({ data: { resource: {
      id: "issue", repository: { planningStatuses: { nodes: [{ name: "In review", id: "review" }] } },
      subIssues: { nodes: [] }, comments: { nodes: comments, pageInfo: { hasNextPage: false } },
    } } });
  }
  const current = pulls[repo];
  if (op === "pr list") {
    assert.equal(args[args.indexOf("--base") + 1], "main");
    return send(current ? [
      { ...current, url: `${url}/pull/1`, headRepository: { id: "fork" } },
      { ...current, url: `${url}/pull/2`, baseRefName: "release" },
      current,
    ] : []);
  }
  if (op === "pr view") return send(current);
  if (repo === "api" && op === fail) return done({ code: 1 }, "", "unavailable");
  writes.push(`${op} ${repo}`);
  if (op === "pr create") {
    assert.ok(args.includes("--draft"));
    assert.equal(args[args.indexOf("--base") + 1], "main");
    pulls[repo] = request(repo, git(origins[repo], "rev-parse", branch));
    return send(pulls[repo].url);
  }
  assert.equal(args[2], current.url);
  if (op === "pr ready") current.isDraft = false;
  else assert.equal(op, "pr edit");
  send("");
});
syncBuiltinESMExports();
const request = (repo, head) => ({
  url: `https://github.com/o/${repo}/pull/3`, headRepository: { id: repo }, headRefName: branch, headRefOid: head,
  state: "OPEN", baseRefName: "main", isDraft: true,
});
const { checkGoal } = await import("./program-completion.mjs");
const { reporting } = await import("./program-github.mjs");
const { finishOf } = await import("./epic-finish.mjs");

try {
  for (const repo of ["root", "api", "unchanged"]) {
    const origin = origins[repo] = join(tmp, "o", repo + ".git");
    const path = paths[repo] = join(tmp, "o", repo);
    git(tmp, "init", "--bare", "-qb", "main", origin);
    git(tmp, "clone", "-q", origin, path);
    git(path, "config", "push.followTags", "true");
    writeFileSync(join(path, "guide.md"), "Export");
    git(path, "add", ".");
    git(path, "commit", "-qm", "base");
    git(path, "tag", "-a", "demo", "-m", "local release");
  }

  const refs = [];
  for (const type of ["program", "epic"]) {
    branch = `${type}/demo`;
    fail = "pr create";
    journal.clear();
    writes = [];
    reports = [];
    statuses = 0;
    const places = {}, last = {};
    for (const [repo, path] of Object.entries(paths)) {
      git(path, "switch", "-qc", branch, "main");
      places[repo] = { path, base: git(path, "rev-parse", "main") };
      if (repo !== "unchanged") git(path, "commit", "--allow-empty", "-qm", "reviewed");
      last[repo] = { result: { disposition: "passed", head: git(path, "rev-parse", branch) } };
    }
    const { root } = paths;
    const ctx = {
      input: { root, goal: "Export", base: "main", worktrees: paths }, id: "demo", run: { id: type }, issue, branch, named: "Build",
      setup: { places: paths, repos: paths, worktree: root },
    };
    const head = last.root.result.head;
    pulls = { root: request("root", head) };
    const goal = await checkGoal(ctx, {
      done: true, note: "Built", coverage: [{ repo: "root", file: "guide.md", line: 1, criterion: "Export" }],
    }).run();
    const run = () => type === "program"
      ? reporting(ctx).land(goal, "Built", 1, new Set()).run()
      : finishOf({
          ...ctx, task: "build", headline: "build", prompts: { summary: "" }, log: [], places, last, tickets: {},
          config: { value: { repos: places } }, plan: { title: "build", seams: [], repos: Object.keys(paths).map((repo) => ({ repo, task: "build", done: "built" })) },
        }, "passed", "reviewed").run();

    git(root, "commit", "--allow-empty", "-qm", "later");
    const later = git(root, "rev-parse", branch);
    if (type === "program") {
      await assert.rejects(run(), /reviewed .* now points at/);
      assert.equal(git(origins.root, "for-each-ref"), "");
      git(root, "switch", "-q", "main");
      git(root, "update-ref", `refs/heads/${branch}`, head, later);
    }
    // The same repository and branch can still point at an unreviewed commit.
    pulls.root.headRefOid = later;
    await assert.rejects(run(), /must be open/);
    assert.deepEqual(writes, []);
    pulls.root.headRefOid = head;
    await assert.rejects(run(), /unavailable/);
    assert.equal(git(origins.root, "rev-parse", branch), head);
    refs.push(`refs/heads/${branch}`);
    assert.equal(git(origins.root, "for-each-ref", "--format=%(refname)"), refs.sort().join("\n"));
    assert.equal(git(origins.unchanged, "for-each-ref"), "");
    assert.deepEqual(writes, ["pr edit root"]);
    assert.equal(statuses, 0);
    assert.deepEqual(reports, []);

    fail = "pr ready";
    pulls.root.headRefOid = later;
    await assert.rejects(run(), /must be open/);
    assert.deepEqual(writes, ["pr edit root", "pr create api"]);
    pulls.root.headRefOid = head;
    await assert.rejects(run(), /unavailable/);
    assert.equal(statuses, 0);
    assert.deepEqual(reports, []);
    assert.deepEqual(writes, ["pr edit root", "pr create api", "pr ready root"]);
    fail = null;
    if (type === "program") {
      comments = [{
        id: "new", authorAssociation: "OWNER", body: "One more requirement", createdAt: "now", url: issue, reactionGroups: [],
      }];
      const paused = await run();
      assert.equal(paused.pending.comments[0].body, "One more requirement");
      assert.equal(statuses, 0);
      assert.deepEqual(reports, []);
      assert.ok(pulls.api.isDraft);
      // The planner accepted a revised proposal. A fresh round has its own steps.
      await reporting(ctx).land(goal, "Revised", 2, new Set(["new"])).run();
      comments = [];
      assert.deepEqual(writes, ["pr edit root", "pr create api", "pr ready root", "pr edit root", "pr edit api", "pr ready api"]);
    } else {
      await run();
      assert.deepEqual(writes, ["pr edit root", "pr create api", "pr ready root", "pr ready api"]);
    }
    assert.equal(statuses, 1);
    assert.equal(reports.length, 1);
    assert.ok(reports[0].includes(pulls.root.url) && reports[0].includes(pulls.api.url));
    if (type === "epic") {
      const [published] = records.get("run-results/epic").repos;
      assert.equal(published.pull, pulls.root.url);
      assert.equal(published.head, head);
      assert.notEqual(git(root, "rev-parse", branch), head);
    }
  }
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
