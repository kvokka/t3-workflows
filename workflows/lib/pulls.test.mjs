// Program and epic delivery through local origins and a GitHub stand-in. Replay from the failed step.
import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { mock } from "node:test";
import { git, projectCommand, records, replay } from "./test-runtime.mjs";

const tmp = mkdtempSync(join(tmpdir(), "pulls-"));
process.env.HOME = process.env.TMPDIR = tmp;
Object.assign(process.env, { GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.org", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.org" });
const { execFile } = childProcess;
const history = replay();
T3.agent = history.agent(() => ({ outcome: "done", value: { done: "built", owner: [], details: "details" } }));

const paths = {}, origins = {};
const issue = "https://github.com/o/root/issues/1";
const { closureMark } = await import("./program-told.mjs");
const { folderFor, inspectPair } = await import("./comparison.mjs");
const { publishComparisons } = await import("./program-evidence.mjs");
let proof;
const part = (n, body, repo = "root") => ({
  url: `https://github.com/o/${repo}/issues/${n}`, state: "CLOSED", stateReason: "COMPLETED", viewerDidAuthor: true, body,
});
const task = (n, epic) => part(n, `<!-- t3 epic ${epic} api -->`, "api");
let comments = [], late, moveRoot, reads = 0, trees = 0;
let branch, fail, pulls, writes, statuses, reports;
mock.method(childProcess, "execFile", (file, args, { cwd, ...options }, done) => {
  if (file === "mise") return done(null, "{}", "");
  if (file === "tail" || projectCommand(file, args)) return execFile(file, args, { cwd, ...options }, done);
  if (file === "t3") {
    assert.deepEqual(args, ["workflow", "show", "cancelled", "--json"]);
    return done(null, JSON.stringify({ steps: [] }), "");
  }
  assert.equal(file, "gh");
  const repo = basename(cwd).startsWith("epic-") ? basename(dirname(cwd)) : basename(cwd);
  const url = `https://github.com/o/${repo}`;
  const target = { id: repo, url, defaultBranchRef: { name: "main" } };
  const send = (data) => done(null, typeof data === "string" ? data : JSON.stringify(data), "");
  const op = args.slice(0, 2).join(" ");
  const current = pulls[repo];
  if (op === "issue comment") {
    if (fail === op) return done({ code: 1 }, "", "final comment unavailable");
    reports.push(args.at(-1));
    return send("comment");
  }
  if (op === "api graphql") {
    const line = args.join(" ");
    if (line.includes("repository(owner:")) {
      assert.ok(args.includes("owner={owner}") && args.includes("name={repo}"));
      if (line.includes("pullRequests(")) {
        assert.ok(args.includes("branch=" + branch) && args.includes("--paginate") && args.includes("--slurp"));
        const page = (nodes) => ({ data: { repository: { ...target, pullRequests: { nodes } } } });
        return send(current ? [page([
          { ...current, url: `${url}/pull/1`, headRepository: { id: "fork" } },
          { ...current, url: `${url}/pull/2`, baseRefName: "release" },
        ]), page([current])] : [page([])]);
      }
      reads++;
      if (fail === "race" && reads === 2) current.headRefOid = "unreviewed";
      assert.ok(args.includes("url=" + current.url));
      return send({ data: { repository: target, resource: current } });
    }
    if (line.includes("subIssues(first:") && line.includes("comments(last:")) {
      if (fail === "history") return done({ code: 1 }, "", "history unavailable");
      if (fail === "gap") return send({ data: { resource: { subIssues: { nodes: [part(4, "<!-- t3 program demo m2 -->")] } } } });
      if (fail === "empty") return send({ data: { resource: { subIssues: { nodes: [] } } } });
      trees++;
      assert.match(line, /comments\(last: 1\).*viewerDidAuthor lastEditedAt/s);
      return send({ data: { resource: { subIssues: { nodes: [
        { ...part(2, "<!-- t3 program demo m1 -->"), comments: { nodes: [{ viewerDidAuthor: true, body: proof }] },
          subIssues: { nodes: [
            task(3, "ce01"), task(7, "ce00"), { ...task(8, "ce01"), viewerDidAuthor: false }, part(9, "Manual"),
            { ...task(10, "ce01"), stateReason: "NOT_PLANNED" }, { ...task(11, "ce01"), state: "OPEN", stateReason: null },
          ] } },
        { ...part(4, "<!-- t3 program demo m2 -->"), stateReason: "NOT_PLANNED", subIssues: { nodes: [task(12, "ce01")] } },
        part(5, "<!-- t3 program abcd m1 -->"), { ...part(6, "<!-- t3 program demo m3 -->"), viewerDidAuthor: false },
        part(13, "Manual"),
      ] } } } });
    }
    if (line.includes("nodes(ids:")) return send({ data: { nodes: comments } });
    if (line.includes("addReaction")) {
      Object.assign(comments[0], { lastEditedAt: "later", body: "Edited during receipt",
        reactionGroups: [{ content: "EYES", viewerHasReacted: true }] });
      return send({ data: { r0: { subject: comments[0], reaction: { content: "EYES" } } } });
    }
    if (line.includes("setIssueStatus")) statuses++;
    return send({ data: { resource: {
      id: "issue", repository: { planningStatuses: { nodes: [{ name: "In review", id: "review" }] } },
      subIssues: { nodes: [] }, comments: { nodes: comments, pageInfo: { hasNextPage: false } },
    } } });
  }
  if (op === "pr view") return send(pulls[args[2].split("/").at(-3)]);
  if (op === "pr edit" && fail === "rollback" && args.at(-1).endsWith("Part of " + issue + "."))
    return done({ code: 1 }, "", "rollback interrupted");
  if (repo === "api" && op === fail) return done({ code: 1 }, "", "unavailable");
  writes.push(`${op} ${repo}`);
  if (op === "pr create") {
    assert.ok(args.includes("--draft"));
    assert.equal(args[args.indexOf("--base") + 1], "main");
    pulls[repo] = request(repo, git(origins[repo], "rev-parse", branch));
    pulls[repo].title = args[args.indexOf("--title") + 1];
    pulls[repo].body = args.at(-1);
    return send(pulls[repo].url);
  }
  assert.equal(args[2], current.url);
  if (op === "pr ready") {
    current.isDraft = args.includes("--undo");
    if (repo === "api" && moveRoot) pulls.root.headRefOid = moveRoot;
    if (!current.isDraft && late) comments.push(late);
  } else {
    assert.equal(op, "pr edit");
    if (args.includes("--title")) current.title = args[args.indexOf("--title") + 1];
    current.body = args.at(-1);
  }
  send("");
});
syncBuiltinESMExports();
const request = (repo, head) => ({
  url: `https://github.com/o/${repo}/pull/3`, headRepository: { id: repo }, headRefName: branch, headRefOid: head,
  body: "", state: "OPEN", baseRefName: "main", isDraft: true,
});
const { setPulls } = await import("./github.mjs");
const { checkGoal } = await import("./program-completion.mjs");
const { reporting } = await import("./program-github.mjs");
const { finishOf } = await import("./epic-finish.mjs");
const { worktreeOf } = await import("./epic-repos.mjs");

try {
  for (const repo of ["root", "api", "unchanged"]) {
    const origin = origins[repo] = join(tmp, "o", repo + ".git");
    const path = paths[repo] = join(tmp, "o", repo);
    git(tmp, "init", "--bare", "-qb", "main", origin);
    git(tmp, "clone", "-q", origin, path);
    git(path, "config", "push.followTags", "true");
    writeFileSync(join(path, "t3.json"), '{"scripts":[{"name":"ci","command":"true"}]}');
    writeFileSync(join(path, "guide.md"), "Export");
    git(path, "add", ".");
    git(path, "commit", "-qm", "base");
    git(path, "tag", "-a", "demo", "-m", "local release");
  }

  const refs = [];
  for (const type of ["program", "epic"]) {
    branch = `${type}/demo`;
    fail = "pr create";
    history.journal.clear();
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
      input: { root, goal: "Export", base: "main", worktrees: paths }, id: "demo", n: 3, run: { id: type }, issue, branch, named: "Build",
      setup: { bases: Object.fromEntries(Object.entries(places).map(([name, place]) => [name, place.base])), places: paths, repos: paths, worktree: root },
    };
    const head = last.root.result.head;
    const folder = folderFor(type, 1);
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "before.png"), Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR4nGNgAAAAAgABSK+kcQAAAABJRU5ErkJggg==", "base64"));
    writeFileSync(join(folder, "after.png"), Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR4nGP4DwABAQEAsTj2FAAAAABJRU5ErkJggg==", "base64"));
    writeFileSync(join(folder, "PRIVATE"), "unrelated");
    const pair = { base: places.api.base, head: last.api.result.head, description: "Export adds headers", format: "png" };
    const comparison = await inspectPair(folder, pair, pair.base, pair.head).run();
    last.api.result.comparison = comparison;
    if (type === "program") {
      const repos = ["root", "api"].map((repo) => ({ repo, path: paths[repo], ...last[repo].result }));
      const { published: pairs } = await history.run(publishComparisons(type, branch, repos));
      proof = closureMark("demo", "m1.2", "merge", false, repos, null, "ce01", { pairs });
      assert.ok(!Buffer.from(proof.split(" ").at(-2), "base64").toString().includes(tmp));
      history.journal.clear();
    }
    for (const name of ["api", "unchanged"]) last[name].result.rootHead = head;
    pulls = { root: request("root", head) };
    const goal = await checkGoal(ctx, {
      done: true, note: "Built", coverage: [{ repo: "root", file: "guide.md", line: 1, criterion: "Export" }],
    }, Object.fromEntries(Object.entries(last).map(([repo, { result }]) => [repo, result.head]))).run();
    const run = () => history.run(type === "program"
      ? reporting(ctx).land(goal, "Built", 1, new Set())
      : finishOf({
          ...ctx, snapshot: { head }, task: "build", headline: "build", prompts: { summary: "" }, log: [], places, last, tickets: {},
          config: { value: { repos: places } }, plan: { title: "build", seams: [], repos: Object.keys(paths).map((repo) => ({ repo, task: "build", done: "built" })) },
        }, "passed", "reviewed"));

    git(root, "commit", "--allow-empty", "-qm", "later");
    const later = git(root, "rev-parse", branch);
    await assert.rejects(run(), type === "program" ? /reviewed .* now points at/ : /Expected a clean epic/);
    if (type === "program") assert.equal(git(origins.root, "for-each-ref"), "");
    assert.equal(git(origins.root, "branch", "--list", branch), "");
    git(root, "switch", "-q", "main");
    git(root, "update-ref", `refs/heads/${branch}`, head, later);
    if (type === "epic") git(root, "switch", "-q", branch);
    if (type === "program") {
      fail = "history";
      const previous = pulls.root.body = "Closes https://github.com/o/root/issues/2";
      assert.match(await history.run(reporting(ctx).publish("preview")), /gh-milestones-preview/);
      await assert.rejects(run(), /history unavailable/);
      for (fail of ["gap", "empty"]) await assert.rejects(run(), /Incomplete milestone history/);
      assert.deepEqual(writes, []);
      assert.equal(pulls.root.body, previous);
      assert.equal(statuses, 0);
      fail = "pr create";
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

    if (type === "program") {
      assert.equal(trees, 1);
      assert.match(pulls.root.body, /Closes https:\/\/github.com\/o\/root\/issues\/2/);
      assert.deepEqual(pulls.root.body.match(/issues\/\d+/g), ["issues/2", "issues/4", "issues/2", "issues/1"]);
    }
    fail = "pr ready";
    pulls.root.headRefOid = later;
    await assert.rejects(run(), /must be open/);
    assert.deepEqual(writes, ["pr edit root", "pr create api"]);
    pulls.root.headRefOid = head;
    const api = pulls.api.headRefOid;
    pulls.api.headRefOid = later;
    await assert.rejects(run(), /must be open/);
    assert.ok(pulls.root.isDraft);
    pulls.api.headRefOid = api;
    await assert.rejects(run(), /unavailable/);
    assert.equal(statuses, 0);
    assert.deepEqual(reports, []);
    assert.deepEqual(writes, ["pr edit root", "pr create api", "pr ready root"]);
    // Cancellation reports all observed heads without undoing a ready PR.
    T3.runs = () => Effect.succeed([]);
    const { default: workflow } = await import(`../${type}.mjs`);
    records.set("pulls/cancelled", records.get(`pulls/${type}`));
    pulls.api.headRefOid = later;
    await workflow.onEnd({ root, issue }, { id: "cancelled", outcome: "cancelled" }).run();
    const notice = reports.pop();
    assert.ok(notice.includes(`${pulls.root.url} — ready at ${head}`));
    assert.ok(notice.includes(`${pulls.api.url} — draft at ${later} (expected ${api})`));
    assert.ok(!pulls.root.isDraft && pulls.api.isDraft);
    pulls.api.headRefOid = api;
    fail = null;
    if (type === "program") {
      comments = [{
        id: "new", authorAssociation: "OWNER", body: "One more requirement", createdAt: "now", url: issue, reactionGroups: [],
      }];
      const paused = await run();
      assert.equal(paused.pending.comments[0].body, "One more requirement");
      assert.equal(statuses, 0);
      assert.deepEqual(reports, []);
      assert.ok(pulls.root.isDraft && pulls.api.isDraft);
      // The planner accepted a revised proposal. A fresh round has its own steps.
      await history.run(reporting(ctx).land(goal, "Revised", 2, new Set(["new"])));
      comments = [];
      assert.deepEqual(pulls.api.body.match(/^Closes .*$/gm), ["Closes https://github.com/o/api/issues/3"]);
      assert.deepEqual(pulls.api.body.match(/issues\/\d+/g), ["issues/2", "issues/4", "issues/3", "issues/1"]);
      assert.deepEqual(writes, ["pr edit root", "pr create api", "pr ready root", "pr ready root", "pr ready root", "pr ready api"]);
    } else {
      moveRoot = later;
      await assert.rejects(run(), /must be open/);
      assert.equal(statuses, 0);
      assert.deepEqual(reports, []);
      moveRoot = null;
      pulls.root.headRefOid = head;
      fail = "issue comment";
      await assert.rejects(run(), /final comment unavailable/);
      assert.ok(!records.has("run-results/epic"));
      assert.equal(statuses, 0);
      fail = null;
      await run();
      assert.match(reports[0], /<!-- t3 epic epic end passed -->$/);
      assert.deepEqual(writes, ["pr edit root", "pr create api", "pr ready root", "pr ready api"]);
    }
    assert.equal(statuses, 1);
    assert.equal(reports.length, 1);
    assert.ok(reports[0].includes(pulls.root.url) && reports[0].includes(pulls.api.url));
    const sha = git(origins.api, "rev-parse", `shots/${branch}/${type}`);
    assert.equal(git(origins.api, "ls-tree", "--name-only", sha), "after.png\nbefore.png");
    assert.ok(!pulls.root.body.includes(pair.description));
    for (const text of [pulls.api.body, reports[0]]) {
      for (const expected of [pair.description, pair.base, pair.head, "before.png", "after.png"])
        assert.ok(text.includes(expected), expected);
      assert.ok(text.includes(`https://raw.githubusercontent.com/o/api/${sha}/before.png`));
      assert.ok(!text.includes(tmp) && !text.includes("PRIVATE"));
    }
    if (type === "program") {
      // A single PR is already ready and closes the shared issue when the instruction arrives.
      pulls.root = request("root", head);
      late = { id: "late", authorAssociation: "OWNER", body: "More work", createdAt: "now", url: issue, reactionGroups: [] };
      history.journal.clear();
      const single = { ...ctx, own: true, setup: { ...ctx.setup, repos: {}, places: { root } } };
      const finish = () => history.run(reporting(single).land(goal, "Done", 3, new Set()));
      fail = "rollback";
      await assert.rejects(finish(), /rollback interrupted/);
      assert.ok(pulls.root.isDraft && pulls.root.body.endsWith("Closes " + issue + "."));
      fail = null;
      const pending = await finish();
      assert.equal(pending.pending.comments[0].id, "late");
      assert.ok(pulls.root.isDraft);
      assert.ok(pulls.root.body.endsWith("Part of " + issue + "."));
      assert.deepEqual(pulls.root.body.match(/^Closes .*$/gm), ["Closes https://github.com/o/root/issues/2"]);
      assert.equal(statuses, 1);
      comments = [late];
      late = null;
      const revised = await history.run(reporting(single).land(goal, "Revised", 4, new Set(["late"]), comments));
      assert.equal(revised.pending.comments[0].body, "Edited during receipt");
      assert.ok(pulls.root.isDraft);
      assert.equal(statuses, 1);
      comments = [];
    }
    if (type === "epic") {
      const [published] = records.get("run-results/epic").repos;
      assert.equal(published.pull, pulls.root.url);
      assert.equal(published.head, head);
      assert.equal(git(root, "rev-parse", branch), head);
    }
  }
  // A PR made ready by someone else stays ready if the owner adds a requirement.
  const already = [{ path: paths.root, head: pulls.root.headRefOid, url: pulls.root.url }];
  reads = 0;
  await setPulls("other", branch, already).run();
  assert.equal(reads, 3);
  await assert.rejects(setPulls("other", branch, already, issue).run(), /still ready/);
  assert.equal(pulls.root.isDraft, false);
  // A different head between preflight and the transition prevents even a single ready write.
  reads = 0;
  fail = "race";
  pulls.root.isDraft = true;
  await assert.rejects(setPulls("race", branch, already).run(), /must be open/);
  assert.ok(pulls.root.isDraft);
  fail = null;
  // Publication frees each clean checkout created here. The branch, a borrowed root and new edits stay.
  for (const worktrees of [{}, { root: paths.root }]) {
    const id = worktrees.root ? "partial" : "empty";
    branch = `epic/${id}`;
    history.journal.clear();
    pulls = {};
    const places = {};
    for (const [repo, path] of Object.entries(paths))
      places[repo] = await worktreeOf(path, branch, git(path, "rev-parse", "main"), worktrees[repo], { id }).run();
    git(places.api.path, "commit", "--allow-empty", "-qm", "ready");
    const head = git(places.api.path, "rev-parse", "HEAD");
    const plan = { title: "build", seams: [], repos: [{ repo: "api", task: "build", done: "built" }] };
    const last = { api: { result: { disposition: "passed", head, rootHead: places.root.base } } };
    if (worktrees.root) {
      git(worktrees.root, "commit", "--allow-empty", "-qm", "new gate");
      last.api.result.rootHead = git(worktrees.root, "rev-parse", "HEAD");
      last.root = { result: { disposition: "passed", head: last.api.result.rootHead } };
      // Without a PR for unchanged, the cycle breaks and api must precede root.
      plan.repos.unshift({ repo: "unchanged", task: "audit", done: "checked" }, { repo: "root", task: "gate", done: "checked" });
      last.unchanged = { result: { disposition: "passed", head: places.unchanged.base, rootHead: last.api.result.rootHead } };
      plan.seams.push({ provider: "unchanged", consumers: ["api"] }, { provider: "api", consumers: ["root"] },
        { provider: "root", consumers: ["unchanged"] });
    }
    const set = T3.store.entry;
    T3.store.entry = (key, schema) => {
      const entry = set(key, schema);
      if (key !== `run-results/${id}`) return entry;
      return { ...entry, set: (result) => Effect.tap(entry.set(result), () =>
        Effect.sync(() => writeFileSync(join(places.unchanged.path, "new"), "owner edit"))) };
    };
    await history.run(finishOf({
      input: { root: paths.root, worktrees, thread: "owner" }, id, run: { id }, issue, branch, snapshot: { head: places.root.base, rules: { always: [], topics: [] } },
      task: "build", headline: "build", prompts: { summary: "" }, log: [], places, tickets: {},
      last, plan,
      config: { value: { repos: Object.fromEntries(Object.entries(paths).map(([repo, path]) => [repo, { path }])) } },
    }, "passed", "reviewed"));
    T3.store.entry = set;
    const steps = [...history.journal.keys()];
    assert.ok(steps.indexOf("gh-push-root") < steps.indexOf("gh-push-api"));
    assert.equal(git(origins.root, "rev-parse", branch), last.api.result.rootHead);
    const order = [`1. \`api\`: ${pulls.api.url}`];
    if (worktrees.root) order.push(`2. \`root\`: ${pulls.root.url}`);
    for (const text of [reports.at(-1), records.get(`run-results/${id}`).summary, records.get(`notifications/owner/${id}/notify`)]) {
      assert.equal(text.match(/in the order to merge/g).length, 1);
      assert.deepEqual(text.match(/^\d+\. .*$/gm), order);
      assert.equal(text.split(pulls.api.url).length, 2);
    }
    assert.equal(existsSync(places.root.path), Boolean(worktrees.root));
    assert.equal(existsSync(places.api.path), false);
    assert.equal(git(paths.api, "rev-parse", branch), head);
    assert.equal(git(origins.api, "rev-parse", branch), head);
    assert.equal(git(places.unchanged.path, "status", "--porcelain"), "?? new");
    assert.equal(history.journal.get("worktree-unchanged/remove").outcome, "failed");
  }
  // A red gate on the architect's commit leaves both PRs in draft. Even draft pushes need the root first.
  for (const id of ["docs", "missing", "draft"]) {
    branch = `epic/${id}`;
    history.journal.clear();
    pulls = {};
    const places = {};
    for (const repo of ["root", "api"]) {
      const path = paths[repo];
      git(path, "switch", "-qc", branch, "main");
      places[repo] = { path, base: git(path, "rev-parse", "main") };
      if (repo === "root") writeFileSync(join(path, "t3.json"), '{"scripts":[{"name":"ci","command":"exit 42"}]}');
      git(path, "add", ".");
      git(path, "commit", "--allow-empty", "-qm", "work");
    }
    const ctx = {
      input: { root: paths.root }, id, run: { id }, issue, branch, task: "build", headline: "build",
      prompts: { summary: "" }, log: [], places, tickets: {}, config: { value: { repos: places } },
    };
    if (id === "docs") {
      const head = git(paths.root, "rev-parse", "HEAD");
      await history.run(finishOf({
        ...ctx, snapshot: { head }, plan: { title: id, seams: [], repos: [{ repo: "api" }] },
        last: { api: { result: { disposition: "passed", head: git(paths.api, "rev-parse", "HEAD"), rootHead: head } } },
      }, "passed", "reviewed"));
      assert.equal(records.get("run-results/docs").disposition, "failed");
      assert.ok(pulls.root.isDraft && pulls.api.isDraft);
      assert.ok(!history.journal.has("gh-ready"));
    } else if (id === "missing") {
      fail = "pr create";
      await history.run(finishOf({
        ...ctx, last: {}, plan: { title: id, seams: [], repos: [{ repo: "api" }, { repo: "root" }] },
      }, "failed", "review failed"));
      assert.deepEqual(reports.at(-1).match(/^\d+\. .*$/gm), [`1. \`root\`: ${pulls.root.url}`]);
      assert.match(reports.at(-1), /Publication failures.*`api`.*gh-pull-api/s);
      fail = null;
    } else {
      const draft = { ...ctx, last: {}, plan: { title: id, seams: [], repos: [{ repo: "api" }, { repo: "root" }] } };
      git(paths.api, "switch", "-qc", "personal-work");
      git(paths.api, "commit", "--allow-empty", "-qm", "personal");
      for (const disposition of ["failed", "stopped"]) {
        await assert.rejects(history.run(finishOf(draft, disposition, "review failed")), /personal-work/);
        for (const repo of ["root", "api"]) assert.equal(git(origins[repo], "branch", "--list", branch), "");
      }
      git(paths.api, "switch", "-q", branch);
      git(paths.root, "remote", "set-url", "origin", join(tmp, "o/missing.git"));
      await history.run(finishOf({
        ...ctx, last: {}, plan: { title: id, seams: [], repos: [{ repo: "api" }, { repo: "root" }] },
      }, "failed", "review failed"));
      assert.equal(git(origins.api, "branch", "--list", branch), "");
      assert.match(reports.at(-1), /Skipped because the root commit was not published/);
      assert.doesNotMatch(reports.at(-1), /order to merge|^\d+\./m);
    }
  }
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
