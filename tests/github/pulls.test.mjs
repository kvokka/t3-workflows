// Pull requests: how the end of a program and of an epic pushes accepted commits, opens drafts, makes them ready and takes
// them back, over local origins and a GitHub played for three repositories. A run that failed is replayed from there.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { test } from "node:test";
import { edit, HISTORY, numbered, textsOf } from "../support/github.mjs";
import { claim, milestone, part, task } from "../support/issues.mjs";
import { vouch, wordKey } from "../support/records.mjs";
import { GATE, sandbox } from "../support/repos.mjs";
import { commands, git, records, refused, replay } from "../support/runtime.mjs";

const { finishOf } = await import("../../workflows/src/epic/finish.mjs");
const { folderFor, inspectPair } = await import("../../workflows/src/evidence/comparison.mjs");
const { publishComparisons } = await import("../../workflows/src/evidence/publish.mjs");
const { setPulls } = await import("../../workflows/src/github/pulls.mjs");
const { revision } = await import("../../workflows/src/github/comments.mjs");
const { digestOf } = await import("../../workflows/src/github/proven.mjs");
const { closureMark } = await import("../../workflows/src/github/record.mjs");
const { checkGoal } = await import("../../workflows/src/program/completion.mjs");
const { reporting } = await import("../../workflows/src/program/github.mjs");
const { worktreeOf } = await import("../../workflows/src/runs/worktrees.mjs");
const { settingsFrom } = await import("../../workflows/src/settings/file.mjs");

const settings = settingsFrom("", "settings.toml");
const issue = "https://github.com/o/shop/issues/1";
const png = (data) => Buffer.from(`iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR4n${data}ErkJggg==`, "base64");
const said = (id, body) => ({ id, url: issue, body, createdAt: "now", viewerDidAuthor: false, lastEditedAt: null, editor: null, author: { login: "owner" }, reactionGroups: [] });
// A comment as a round of the architect has read it.
const message = (c) => ({ ...c, digest: digestOf(c.body) });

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
        assert.ok(args.includes("branch=" + branch) && args.includes("--paginate") && args.includes("--slurp"));
        const page = (nodes) => ({ data: { repository: { ...target, pullRequests: { nodes } } } });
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
const checkouts = (t, branch) => {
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
const commit = (path, message = "reviewed") => (git(path, "commit", "--allow-empty", "-qm", message), git(path, "rev-parse", "HEAD"));

// A program or an epic whose work was accepted: a commit in the platform and one in `api`, which has a comparison, and a
// draft of the platform's open since an earlier preview. `finish()` ends it and `later` is a commit nobody reviewed.
const accepted = async (t, type) => {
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
  const program = { ...ctx, n: 3, headline: "Export", named: "Build", setup: { bases, places: paths, repos, worktree: project } };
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
  const epic = { ...ctx, planned: bases.platform, task: "build", headline: "build", prompts: { summary: "" }, log: [], places, last, tickets: {},
    repos: places, plan: { title: "build", seams: [], repos: Object.keys(paths).map((repo) => ({ repo, task: "build", done: "built" })) } };
  hub.pulls.shop = hub.request("shop", heads.platform);
  const land = (round, shown = [], read = []) => run(reporting(program).land(goal, "Built", round, new Set(shown.map((c) => revision(message(c)))), read.map(message)));
  return {
    ...at, branch, heads, pair, goal, program, land, later: git(project, "commit-tree", `${heads.platform}^{tree}`, "-p", heads.platform, "-m", "later"),
    finish: () => type === "program" ? land(1) : run(finishOf(epic, "passed", "reviewed")),
  };
};

for (const type of ["program", "epic"]) {
  test(`${type}: a branch that moved after its review is not published`, async (t) => {
    const { branch, finish, hub, later, paths, pushed } = await accepted(t, type);
    const before = pushed("shop");
    git(paths.platform, "reset", "-q", "--hard", later);
    await assert.rejects(finish(), type === "program" ? /reviewed .* now points at/ : /Expected a clean epic/);
    assert.deepEqual(pushed("shop"), before);
    assert.ok(!before.includes(`refs/heads/${branch}`));
    assert.deepEqual(hub.writes, []);
  });

  test(`${type}: a pull request at an unreviewed commit is not written, and when the member's cannot be made only the platform's branch is pushed first`, async (t) => {
    const { at, branch, finish, heads, hub, later, pushed } = await accepted(t, type);
    hub.pulls.shop.headRefOid = later;
    await assert.rejects(finish(), /must be open/);
    assert.deepEqual(hub.writes, []);
    hub.pulls.shop.headRefOid = heads.platform;
    hub.fail = "pr create";
    await assert.rejects(finish(), /unavailable/);
    assert.equal(at("shop"), heads.platform);
    assert.deepEqual(pushed("shop"), [`refs/heads/${branch}`]); // no tag
    assert.deepEqual(pushed("unchanged"), []);
    assert.deepEqual([hub.writes, hub.statuses, hub.reports], [["pr edit shop"], 0, []]);
    if (type === "program") {
      assert.equal(hub.histories, 1);
      assert.match(hub.pulls.shop.body, /Closes https:\/\/github.com\/o\/shop\/issues\/2/);
      assert.deepEqual(hub.pulls.shop.body.match(/issues\/\d+/g), ["issues/2", "issues/4", "issues/2", "issues/1"]);
    }
  });

  test(`${type}: no pull request is made ready while one of them is at an unreviewed commit, and a ready that fails reports nothing`, async (t) => {
    const { finish, heads, hub, later } = await accepted(t, type);
    hub.wrote = (write) => { if (write === "pr create api") hub.pulls.shop.headRefOid = later; };
    await assert.rejects(finish(), /must be open/);
    hub.pulls.shop.headRefOid = heads.platform;
    hub.pulls.api.headRefOid = later;
    await assert.rejects(finish(), /must be open/);
    assert.deepEqual(hub.writes, ["pr edit shop", "pr create api"]);
    hub.pulls.api.headRefOid = heads.api;
    hub.fail = "pr ready";
    await assert.rejects(finish(), /unavailable/);
    assert.deepEqual([hub.statuses, hub.reports], [0, []]);
    assert.deepEqual(hub.writes, ["pr edit shop", "pr create api", "pr ready shop"]);
  });

  test(`${type}: a cancel reports the head each pull request was seen at, and a ready one stays ready`, async (t) => {
    const { finish, heads, hub, later, paths } = await accepted(t, type);
    hub.fail = "pr ready";
    await assert.rejects(finish(), /unavailable/);
    hub.pulls.api.headRefOid = later;
    commands.runs[type] = { steps: [] };
    const { default: workflow } = await import(`../../workflows/${type}.mjs`);
    await workflow.onEnd({ project: paths.platform, issue }, { id: type, outcome: "cancelled" }).run();
    const [notice, ...more] = hub.reports;
    assert.deepEqual(more, []);
    assert.ok(notice.includes(`${hub.pulls.shop.url} — ready at ${heads.platform}`));
    assert.ok(notice.includes(`${hub.pulls.api.url} — draft at ${later} (expected ${heads.api})`));
    assert.ok(!hub.pulls.shop.isDraft && hub.pulls.api.isDraft);
  });

  test(`${type}: one report and one status, and the comparison with its pictures in the member's pull request and the report alone`, async (t) => {
    const { branch, finish, heads, hub, origins, pair, paths, tmp } = await accepted(t, type);
    await finish();
    assert.ok(!hub.pulls.shop.isDraft && !hub.pulls.api.isDraft);
    assert.equal(hub.statuses, 1);
    const [report, ...more] = hub.reports;
    assert.deepEqual(more, []);
    assert.ok(report.includes(hub.pulls.shop.url) && report.includes(hub.pulls.api.url));
    const sha = git(origins.api, "rev-parse", `shots/${branch}/${type}`);
    assert.equal(git(origins.api, "ls-tree", "--name-only", sha), "after.png\nbefore.png");
    assert.ok(!hub.pulls.shop.body.includes(pair.description));
    for (const text of [hub.pulls.api.body, report]) {
      for (const expected of [pair.description, pair.base, pair.head, "before.png", "after.png"]) assert.ok(text.includes(expected), expected);
      assert.ok(text.includes(`https://raw.githubusercontent.com/o/api/${sha}/before.png`));
      assert.ok(!text.includes(tmp) && !text.includes("PRIVATE"));
    }
    if (type === "program") {
      assert.deepEqual(hub.pulls.api.body.match(/^Closes .*$/gm), ["Closes https://github.com/o/api/issues/3"]);
      assert.deepEqual(hub.pulls.api.body.match(/issues\/\d+/g), ["issues/2", "issues/4", "issues/3", "issues/1"]);
    } else {
      assert.match(report, /<!-- t3 epic epic end passed -->$/);
      const [published] = records.get("run-results/epic").repos;
      assert.deepEqual([published.pull, published.head], [hub.pulls.shop.url, heads.platform]);
      assert.equal(git(paths.platform, "rev-parse", branch), heads.platform);
    }
  });
}

test("program: while the history of its milestones cannot be read or has a gap, no pull request is written", async (t) => {
  const { finish, hub, program, run } = await accepted(t, "program");
  const previous = hub.pulls.shop.body = "Closes https://github.com/o/shop/issues/2";
  hub.fail = "history";
  assert.match(await run(reporting(program).publish("preview")), /gh-milestones-preview/);
  await assert.rejects(finish(), /history unavailable/);
  for (hub.fail of ["gap", "empty"]) await assert.rejects(finish(), /Incomplete milestone history/);
  assert.deepEqual([hub.writes, hub.pulls.shop.body, hub.statuses], [[], previous, 0]);
});

test("program: a new comment of the owner takes every pull request back to draft, and the round that took it in makes them ready", async (t) => {
  const { finish, hub, land } = await accepted(t, "program");
  hub.fail = "pr ready";
  await assert.rejects(finish(), /unavailable/);
  assert.ok(!hub.pulls.shop.isDraft);
  hub.fail = null;
  hub.comments = [said("new", "One more requirement")];
  const { pending } = await finish();
  assert.equal(pending.comments[0].body, "One more requirement");
  assert.deepEqual([hub.statuses, hub.reports], [0, []]);
  assert.ok(hub.pulls.shop.isDraft && hub.pulls.api.isDraft);
  // The planner accepted a revised proposal. A fresh round has its own steps.
  await land(2, [...hub.comments]);
  assert.ok(!hub.pulls.shop.isDraft && !hub.pulls.api.isDraft);
  assert.deepEqual(hub.writes, ["pr edit shop", "pr create api", "pr ready shop", "pr ready shop", "pr ready shop", "pr ready api"]);
});

test("program: a single pull request that is ready and closes the shared issue goes back to draft when an instruction arrives late", async (t) => {
  const { goal, hub, paths, program, run } = await accepted(t, "program");
  const single = { ...program, own: true, setup: { ...program.setup, repos: {}, places: { platform: paths.platform } } };
  const land = (round, shown = [], read = []) => run(reporting(single).land(goal, "Done", round, new Set(shown.map((c) => revision(message(c)))), read.map(message)));
  hub.wrote = () => { if (!hub.pulls.shop.isDraft) hub.comments = [said("late", "More work")]; };
  hub.fail = "rollback";
  await assert.rejects(land(3), /rollback interrupted/);
  assert.ok(hub.pulls.shop.isDraft && hub.pulls.shop.body.endsWith(`Closes ${issue}.`));
  hub.fail = null;
  hub.wrote = () => {};
  const { pending } = await land(3);
  assert.equal(pending.comments[0].id, "late");
  assert.ok(hub.pulls.shop.isDraft && hub.pulls.shop.body.endsWith(`Part of ${issue}.<!-- closes -->`));
  assert.deepEqual(hub.pulls.shop.body.match(/^Closes .*$/gm), ["Closes https://github.com/o/shop/issues/2"]);
  // The owner edits the comment while its receipt is written.
  const revised = await land(4, [{ ...hub.comments[0] }], hub.comments);
  assert.equal(revised.pending.comments[0].body, "Edited during receipt");
  assert.ok(hub.pulls.shop.isDraft);
  assert.deepEqual([hub.statuses, hub.reports], [0, []]);
});

test("epic: a platform that moved or a final comment that failed leaves no result, and the replay makes both pull requests ready", async (t) => {
  const { finish, heads, hub, later } = await accepted(t, "epic");
  hub.wrote = (write) => { if (write === "pr ready api") hub.pulls.shop.headRefOid = later; };
  await assert.rejects(finish(), /must be open/);
  assert.deepEqual([hub.statuses, hub.reports], [0, []]);
  hub.pulls.shop.headRefOid = heads.platform;
  hub.fail = "issue comment";
  await assert.rejects(finish(), /final comment unavailable/);
  assert.ok(!records.has("run-results/epic"));
  assert.equal(hub.statuses, 0);
  hub.fail = null;
  await finish();
  assert.equal(records.get("run-results/epic").disposition, "passed");
  assert.deepEqual(hub.writes, ["pr edit shop", "pr create api", "pr ready shop", "pr ready api"]);
});

test("a pull request that someone else made ready stays ready when the owner adds a requirement", async (t) => {
  const { branch, heads, hub, paths } = await accepted(t, "epic");
  const one = [{ path: paths.platform, head: heads.platform, url: hub.pulls.shop.url }];
  hub.pulls.shop.isDraft = false;
  await setPulls("other", branch, one).run();
  assert.equal(hub.reads, 3);
  await assert.rejects(setPulls("other", branch, one, issue).run(), /still ready/);
  assert.equal(hub.pulls.shop.isDraft, false);
});

test("a pull request whose way to ready lost its reply goes back to draft all the same", async (t) => {
  const { branch, heads, hub, paths } = await accepted(t, "epic");
  const one = [{ path: paths.platform, head: heads.platform, url: hub.pulls.shop.url }];
  const { gh } = commands;
  commands.gh = (args, options) => args[1] === "ready" ? (gh(args, options), refused("reply lost")) : gh(args, options);
  await assert.rejects(setPulls("lost", branch, one).run(), /reply lost/);
  commands.gh = gh;
  await setPulls("lost", branch, one).run();
  assert.equal(hub.pulls.shop.isDraft, false);
  await setPulls("lost", branch, one, issue).run();
  assert.equal(hub.pulls.shop.isDraft, true);
});

test("a head that changes between the check and the transition prevents even one ready", async (t) => {
  const { branch, heads, hub, paths } = await accepted(t, "epic");
  hub.read = (n) => { if (n === 2) hub.pulls.shop.headRefOid = "unreviewed"; };
  await assert.rejects(setPulls("race", branch, [{ path: paths.platform, head: heads.platform, url: hub.pulls.shop.url }]).run(), /must be open/);
  assert.ok(hub.pulls.shop.isDraft);
  assert.deepEqual(hub.writes, []);
});

for (const borrowed of [false, true]) {
  test(`publication frees each clean checkout the epic made, ${borrowed ? "but not a platform it borrowed" : "all of them its own"}: the branch and a checkout with a new edit stay`, async (t) => {
    const branch = "epic/e1";
    const { at, hub, journal, paths, run } = checkouts(t, branch);
    const { platform: project } = paths;
    const worktrees = borrowed ? { platform: project } : {};
    const places = {};
    for (const [repo, path] of Object.entries(paths))
      places[repo] = await worktreeOf(path, branch, git(path, "rev-parse", "main"), worktrees[repo], { id: "e1" }).run();
    const head = commit(places.api.path);
    const platform = borrowed ? commit(project) : places.platform.base;
    const plan = { title: "build", seams: [], repos: [{ repo: "api", task: "build", done: "built" }] };
    const passed = (head) => ({ left: { branch, head, dirty: 0 }, result: { disposition: "passed", head } });
    const last = { api: passed(head) };
    if (borrowed) {
      last.platform = passed(platform);
      last.unchanged = passed(places.unchanged.base);
      // Without a pull request for `unchanged`, the cycle breaks and `api` must precede the platform.
      plan.repos.unshift({ repo: "unchanged", task: "audit", done: "checked" }, { repo: "platform", task: "gate", done: "checked" });
      plan.seams.push({ provider: "unchanged", consumers: ["api"] }, { provider: "api", consumers: ["platform"] },
        { provider: "platform", consumers: ["unchanged"] });
    }
    // The owner starts to edit once the result is stored.
    const { entry } = T3.store;
    t.mock.method(T3.store, "entry", (key, schema) => {
      const stored = entry(key, schema);
      return key !== "run-results/e1" ? stored : { ...stored, set: (result) => Effect.tap(stored.set(result), () =>
        Effect.sync(() => writeFileSync(join(places.unchanged.path, "new"), "owner edit"))) };
    });
    await run(finishOf({
      input: { project, worktrees, thread: "owner" }, settings, refs: {}, id: "e1", run: { id: "e1" }, issue, branch, planned: places.platform.base,
      task: "build", headline: "build", prompts: { summary: "" }, log: [], places, tickets: {}, last, plan,
      repos: Object.fromEntries(Object.entries(paths).map(([repo, path]) => [repo, { path }])),
    }, "passed", "reviewed"));
    const steps = [...journal.keys()];
    assert.ok(steps.indexOf("gh-push-platform") < steps.indexOf("gh-push-api"));
    assert.deepEqual([at("shop"), at("api")], [platform, head]);
    const order = [`1. \`api\`: ${hub.pulls.api.url}`, ...(borrowed ? [`2. \`platform\`: ${hub.pulls.shop.url}`] : [])];
    for (const text of [hub.reports.at(-1), records.get("run-results/e1").summary, records.get("notifications/owner/e1/notify")]) {
      assert.equal(text.match(/in the order to merge/g).length, 1);
      assert.deepEqual(text.match(/^\d+\. .*$/gm), order);
      assert.equal(text.split(hub.pulls.api.url).length, 2);
    }
    assert.deepEqual([existsSync(places.platform.path), existsSync(places.api.path)], [borrowed, false]);
    assert.equal(git(paths.api, "rev-parse", branch), head);
    assert.equal(git(places.unchanged.path, "status", "--porcelain"), "?? new");
    assert.equal(journal.get("worktree-unchanged/remove").outcome, "failed");
  });
}

// An epic that ends with work in the platform and in `api`, of which only `api` has a task unless `tasks` says otherwise.
const ending = (t, { tasks = ["api"], gate } = {}) => {
  const branch = "epic/e1";
  const at = checkouts(t, branch);
  const places = {};
  for (const repo of ["platform", "api"]) {
    const path = at.paths[repo];
    places[repo] = { path, base: git(path, "rev-parse", "main"), created: false };
    git(path, "switch", "-qc", branch);
    if (gate && repo === "platform") writeFileSync(join(path, "t3.json"), gate);
    git(path, "add", ".");
    commit(path);
  }
  const heads = Object.fromEntries(Object.keys(places).map((repo) => [repo, git(at.paths[repo], "rev-parse", "HEAD")]));
  const last = Object.fromEntries(tasks.map((repo) => [repo, { outcome: "stopped", left: { branch, head: heads[repo], dirty: 0 } }]));
  const ctx = {
    input: { project: at.paths.platform }, settings, refs: {}, id: "e1", run: { id: "e1" }, issue, branch, planned: heads.platform, task: "build", headline: "build",
    prompts: { summary: "" }, log: [], places, tickets: {}, repos: places, last, plan: { title: "build", seams: [], repos: tasks.map((repo) => ({ repo })) },
  };
  return { ...at, branch, heads, end: (disposition, more) => at.run(finishOf({ ...ctx, ...more }, disposition, "reviewed")) };
};

test("a red gate on the architect's commit, which no loop checked, fails the epic and leaves both pull requests in draft", async (t) => {
  const { branch, end, heads, hub, journal } = ending(t, { gate: '{"scripts":[{"name":"ci","command":"exit 42"}]}' });
  await end("passed", { last: { api: { left: { branch, head: heads.api, dirty: 0 }, result: { disposition: "passed", head: heads.api } } } });
  assert.equal(records.get("run-results/e1").disposition, "failed");
  assert.match(hub.reports.at(-1), /platform at \S+ failed CI \(exit 42\)/);
  assert.ok(hub.pulls.shop.isDraft && hub.pulls.api.isDraft);
  assert.ok(!journal.has("gh-ready"));
});

test("a pull request of a failed epic that cannot be made is a publication failure in the report, beside the platform's", async (t) => {
  const { end, hub } = ending(t, { tasks: ["api", "platform"] });
  hub.fail = "pr create";
  await end("failed");
  assert.deepEqual(hub.reports.at(-1).match(/^\d+\. .*$/gm), [`1. \`platform\`: ${hub.pulls.shop.url}`]);
  assert.match(hub.reports.at(-1), /Publication failures.*`api`.*gh-pull-api/s);
});

test("an epic pushes no commit that came after a session of an interface that failed, and waits for whoever made it", async (t) => {
  const { branch, end, heads, paths, pushed } = ending(t, { tasks: ["api", "platform"] });
  // Nobody could look at the checkout after that session. Its thread did something last a minute ago.
  records.set(wordKey(paths.api, branch), { run: "e1", at: { head: heads.api, branch, dirty: 0 }, writer: "side" });
  Object.assign(commands, { runs: { e1: { run: { runId: "e1", status: "running", endedAt: null }, steps: [{ name: "side", kind: "agent", status: "failed", threadId: "side" }] } },
    threads: { side: { threadId: "side", status: "failed", activeRunId: null, updatedAt: new Date(Date.now() - 60_000).toISOString() } } });
  commit(paths.api, "personal");
  await assert.rejects(end("stopped", { last: {} }), /The run e1 was cut short at \S+, and .*Move your work away, then run t3 workflow resume e1/);
  assert.deepEqual([pushed("shop"), pushed("api")], [[], []]);
  commands.threads.side.updatedAt = new Date().toISOString(); // the commit is its own then
  await end("stopped", { last: {} });
  assert.equal(pushed("api").length, 1);
});

test("a failed epic pushes no draft from another branch, and none of a member when the platform's commit was not published", async (t) => {
  const { branch, end, hub, paths, pushed } = ending(t, { tasks: ["api", "platform"] });
  git(paths.api, "switch", "-qc", "personal-work");
  commit(paths.api, "personal");
  for (const disposition of ["failed", "stopped"]) {
    await assert.rejects(end(disposition), /personal-work/);
    assert.deepEqual([pushed("shop"), pushed("api")], [[], []]);
  }
  git(paths.api, "switch", "-q", branch);
  git(paths.platform, "remote", "set-url", "origin", `${paths.platform}-missing.git`);
  await end("failed");
  assert.deepEqual(pushed("api"), []);
  assert.match(hub.reports.at(-1), /`api`: Skipped because the platform's commit was not published/);
  assert.doesNotMatch(hub.reports.at(-1), /order to merge|^\d+\./m);
});
