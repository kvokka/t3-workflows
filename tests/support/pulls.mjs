// The scene of a delivery: a program or an epic with accepted work in local origins, and a GitHub played for its three repositories.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { edit, HISTORY, numbered, textsOf } from "./github.mjs";
import { claim, milestone, part, task } from "./issues.mjs";
import { vouch } from "./records.mjs";
import { GATE, sandbox } from "./repos.mjs";
import { commands, git, records, refused, replay } from "./runtime.mjs";

const { finishOf } = await import("../../workflows/src/epic/finish.mjs");
const { folderFor, inspectPair } = await import("../../workflows/src/evidence/comparison.mjs");
const { publishComparisons } = await import("../../workflows/src/evidence/publish.mjs");
const { digestOf } = await import("../../workflows/src/github/proven.mjs");
const { closureMark } = await import("../../workflows/src/github/record.mjs");
const { checkGoal } = await import("../../workflows/src/program/completion.mjs");
const { reporting } = await import("../../workflows/src/program/github.mjs");
const { settingsFrom } = await import("../../workflows/src/settings/file.mjs");

export const settings = settingsFrom("", "settings.toml");
export const issue = "https://github.com/o/shop/issues/1";
const png = (data) => Buffer.from(`iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR4n${data}ErkJggg==`, "base64");
export const said = (id, body) => ({ id, url: issue, body, createdAt: "now", viewerDidAuthor: false, lastEditedAt: null, editor: null, author: { login: "owner" }, reactionGroups: [] });
// A comment as a round of the architect has read it.
export const message = (c) => ({ ...c, digest: digestOf(c.body) });

// GitHub, played for the repository of the folder a call is made in. Fields of the result: `pulls` by repository,
// `comments` on the issue, `writes` to pull requests in order, `reports` on the issue, `statuses` how often its status was
// set, `proof` the closing record of milestone 1. A scenario sets `fail` to the call to refuse (one on a pull request
// only in `api`) and `wrote(write)` to change what GitHub holds after a write.
const gitHub = (branch, origins) => {
  const hub = { pulls: {}, comments: [], writes: [], reports: [], statuses: 0, histories: 0, reads: 0, proof: "", fail: null, wrote: () => {} };
  hub.request = (repo, head) => ({
    url: `https://github.com/o/${repo}/pull/3`, headRepository: { id: repo }, headRefName: branch, headRefOid: head,
    title: "", body: "", state: "OPEN", baseRefName: "main", isDraft: true,
  });
  const milestones = () => {
    if (hub.fail === "history") return refused("history unavailable");
    const nodes = hub.fail === "gap" ? [milestone(4, "demo m2")] : hub.fail === "empty" ? [] : [
      { ...milestone(2, "demo m1"),
        subIssues: { nodes: [
          task(3, "ce01"), task(7, "ce00"), { ...claim(8, "ce01"), viewerDidAuthor: false }, part(9, "Manual"), claim(14, "ce01"),
          { ...task(10, "ce01"), stateReason: "NOT_PLANNED" }, { ...task(11, "ce01"), state: "OPEN", stateReason: null },
        ] } },
      { ...milestone(4, "demo m2"), stateReason: "NOT_PLANNED", subIssues: { nodes: [task(12, "ce01")] } },
      milestone(5, "abcd m1"), { ...part(6, "<!-- t3 program demo m3 -->"), viewerDidAuthor: false },
      part(13, "Manual"),
    ];
    hub.histories++;
    return { data: { resource: { subIssues: { nodes } } } };
  };
  const graphql = (args, repo, target) => {
    const line = args.join(" ");
    const current = hub.pulls[repo];
    if (line.includes("trusted-users.toml")) return { data: { repository: { object: { text: 'github = ["owner"]', isTruncated: false } } } };
    if (line.includes("repository(owner:")) {
      assert.ok(args.includes("owner={owner}") && args.includes("name={repo}"));
      if (line.includes("pullRequests(")) {
        assert.ok(args.includes("branch=" + branch) && args.includes(`ref=refs/heads/${branch}`) && args.includes("--paginate") && args.includes("--slurp"));
        const pushed = git(origins[repo], "branch", "--list", branch) ? { target: { oid: git(origins[repo], "rev-parse", branch) } } : null;
        const page = (nodes) => ({ data: { repository: { ...target, pushed, pullRequests: { nodes } } } });
        // One from a fork and one into another branch come before the run's own.
        return current ? [page([
          { ...current, url: `${target.url}/pull/1`, headRepository: { id: "fork" } },
          { ...current, url: `${target.url}/pull/2`, baseRefName: "release" },
        ]), page([current])] : [page([])];
      }
      hub.reads++;
      hub.read?.(hub.reads);
      assert.ok(args.includes("url=" + current.url));
      return { data: { repository: target, resource: current } };
    }
    if (line.includes(HISTORY)) return { data: { resource: textsOf(current) } };
    if (line.includes("subIssues(first:")) return milestones();
    if (line.includes(`url=${part(2).url}`)) {
      vouch(part(2).url, hub.proof);
      const closing = { url: "closing", body: hub.proof, viewerDidAuthor: true, lastEditedAt: null };
      return { data: { resource: { comments: { nodes: [closing], pageInfo: { hasNextPage: false } } } } };
    }
    if (line.includes("nodes(ids:")) return { data: { nodes: hub.comments } };
    if (line.includes("addReaction")) {
      Object.assign(hub.comments[0], { lastEditedAt: "later", editor: { login: "owner" }, body: "Edited during receipt",
        userContentEdits: { nodes: [{ editor: { login: "owner" } }], pageInfo: { hasNextPage: false } },
        reactionGroups: [{ content: "EYES", viewerHasReacted: true }] });
      return { data: { r0: { subject: hub.comments[0], reaction: { content: "EYES" } } } };
    }
    if (line.includes("setIssueStatus")) hub.statuses++;
    return { data: { resource: {
      id: "issue", repository: { planningStatuses: { nodes: [{ name: "In review", id: "review" }] } },
      subIssues: { nodes: [] }, comments: { nodes: numbered(issue, hub.comments), pageInfo: { hasNextPage: false } },
    } } };
  };
  commands.gh = (args, { cwd }) => {
    const repo = basename(cwd).startsWith("epic-") ? basename(dirname(cwd)) : basename(cwd);
    const target = { id: repo, url: `https://github.com/o/${repo}`, defaultBranchRef: { name: "main" } };
    const op = args.slice(0, 2).join(" ");
    if (op === "api graphql") return graphql(args, repo, target);
    if (op === "pr view") return hub.pulls[args[2].split("/").at(-3)];
    if (op === "issue comment") return hub.fail === op ? refused("final comment unavailable") : (hub.reports.push(args.at(-1)), "comment");
    if (op === "pr edit" && hub.fail === "rollback" && args.at(-1).endsWith(`Part of ${issue}.<!-- closes -->`)) return refused("rollback interrupted");
    if (repo === "api" && op === hub.fail) return refused("unavailable");
    const value = (name) => args[args.indexOf(name) + 1];
    if (op === "pr create") {
      assert.ok(args.includes("--draft"));
      assert.equal(value("--base"), "main");
      hub.pulls[repo] = { ...hub.request(repo, git(origins[repo], "rev-parse", branch)), title: value("--title"), body: args.at(-1), created: args.at(-1) };
    } else {
      const current = hub.pulls[repo];
      assert.equal(args[2], current.url);
      if (op === "pr ready") current.isDraft = args.includes("--undo");
      else {
        assert.equal(op, "pr edit");
        edit(current, "t3", { ...(args.includes("--title") && { title: value("--title") }), body: args.at(-1) });
      }
    }
    hub.writes.push(`${op} ${repo}`);
    hub.wrote(`${op} ${repo}`);
    return hub.pulls[repo].url;
  };
  return hub;
};

// Three repositories on GitHub and here: the platform `shop`, `api` and `unchanged`, each with a tag nobody asked to push.
export const checkouts = (t, branch) => {
  const { repo, dir, cleanup } = sandbox("pulls");
  t.after(cleanup);
  records.clear();
  const { agent, journal, run } = replay();
  T3.agent = agent(() => ({ outcome: "done", value: { done: "built", owner: [], details: "details" } }));
  T3.runs = () => Effect.succeed([]);
  const paths = {}, origins = {};
  for (const name of ["shop", "api", "unchanged"]) {
    const path = repo(name, { origin: true, files: { "t3.json": GATE, "guide.md": "Export" } });
    git(path, "config", "push.followTags", "true");
    git(path, "tag", "-a", "demo", "-m", "local release");
    const key = name === "shop" ? "platform" : name;
    paths[key] = path;
    origins[name] = `${path}.git`;
  }
  const pushed = (name) => git(origins[name], "for-each-ref", "--format=%(refname)").split("\n").filter((ref) => ref !== "refs/heads/main");
  const at = (name) => git(origins[name], "rev-parse", branch);
  return { tmp: dir, paths, origins, pushed, at, journal, run, hub: gitHub(branch, origins) };
};
export const commit = (path, message = "reviewed") => (git(path, "commit", "--allow-empty", "-qm", message), git(path, "rev-parse", "HEAD"));

// A program or an epic whose work was accepted: a commit in the platform and one in `api`, which has a comparison, and a
// draft of the platform's open since an earlier preview. `finish()` ends it and `later` is a commit nobody reviewed.
export const accepted = async (t, type) => {
  const branch = `${type}/demo`;
  const at = checkouts(t, branch);
  const { hub, paths, run, tmp } = at;
  const places = {}, heads = {};
  for (const [repo, path] of Object.entries(paths)) {
    const base = git(path, "rev-parse", "main");
    git(path, "switch", "-qc", branch);
    places[repo] = { path, base, created: false };
    heads[repo] = repo === "unchanged" ? base : commit(path);
  }
  const bases = Object.fromEntries(Object.entries(places).map(([repo, { base }]) => [repo, base]));
  const folder = folderFor(type, 1);
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "before.png"), png("GNgAAAAAgABSK+kcQAAAABJRU5"));
  writeFileSync(join(folder, "after.png"), png("GP4DwABAQEAsTj2FAAAAABJRU5"));
  writeFileSync(join(folder, "PRIVATE"), "unrelated");
  const pair = { base: bases.api, head: heads.api, description: "Export adds headers", format: "png" };
  const comparison = await inspectPair(folder, pair, pair.base, pair.head).run();
  const { platform: project, ...repos } = paths;
  const ctx = { input: { project, goal: "Export", base: "main", worktrees: paths }, settings, refs: {}, id: "demo", run: { id: type }, issue, branch };
  const program = { ...ctx, n: 3, headline: "Export", named: "Build", accepted: heads, setup: { bases, places: paths, repos, worktree: project } };
  let goal;
  if (type === "program") {
    const merged = ["platform", "api"].map((repo) => ({ repo, path: paths[repo], head: heads[repo], ...(repo === "api" && { comparison }) }));
    const { published } = await run(publishComparisons(type, branch, merged));
    hub.proof = closureMark("demo", "m1.2", "merge", false, merged, null, "ce01", { pairs: published });
    assert.ok(!Buffer.from(hub.proof.split(" ").at(-2), "base64").toString().includes(tmp));
    at.journal.clear();
    goal = await checkGoal(program, {
      done: true, note: "Built", coverage: [{ repo: "platform", file: "guide.md", line: 1, criterion: "Export" }],
    }, heads).run();
  }
  const last = Object.fromEntries(Object.keys(paths).map((repo) =>
    [repo, { left: { branch, head: heads[repo], dirty: 0 }, result: { disposition: "passed", head: heads[repo], ...(repo === "api" && { comparison }) } }]));
  const epic = { ...ctx, closed: () => Effect.succeed(false), planned: bases.platform, task: "build", headline: "build", prompts: { summary: "" }, log: [], places, last, tickets: {},
    repos: places, plan: { title: "build", seams: [], repos: Object.keys(paths).map((repo) => ({ repo, task: "build", done: "built" })) } };
  hub.pulls.shop = hub.request("shop", heads.platform);
  const land = (round, shown = [], read = []) => run(reporting(program).land(goal, "Built", round, new Map(shown.map((c) => [message(c).id, message(c).digest])), read.map(message)));
  return {
    ...at, branch, heads, pair, goal, program, land, later: git(project, "commit-tree", `${heads.platform}^{tree}`, "-p", heads.platform, "-m", "later"),
    finish: () => type === "program" ? land(1) : run(finishOf(epic, "passed", "reviewed")),
  };
};
