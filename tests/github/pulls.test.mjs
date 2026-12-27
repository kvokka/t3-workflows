// Pull requests: how the end of a program and of an epic pushes accepted commits, opens drafts, makes them ready and takes
// them back, over local origins and a GitHub played for three repositories. A run that failed is replayed from there.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { accepted, checkouts, commit, issue, message, said, settings } from "../support/pulls.mjs";
import { wordKey } from "../support/records.mjs";
import { commands, git, records, refused } from "../support/runtime.mjs";

const { beginExecution, endExecution, watch } = await import("../../workflows/src/engine/executions.mjs");
const { finishOf } = await import("../../workflows/src/epic/finish.mjs");
const { setPulls } = await import("../../workflows/src/github/pulls.mjs");
const { reporting } = await import("../../workflows/src/program/github.mjs");
const { worktreeOf } = await import("../../workflows/src/runs/worktrees.mjs");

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
  const land = (round, shown = [], read = []) => run(reporting(single).land(goal, "Done", round, new Map(shown.map((c) => [message(c).id, message(c).digest])), read.map(message)));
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

test("epic: one that could not tell its end tells nothing once a pull request has changed, and does once that is as before or merged", async (t) => {
  for (const change of [({ api }, later) => { api.headRefOid = later; }, ({ api }) => { api.state = "CLOSED"; }, ({ shop }) => { shop.isDraft = true; },
    ({ api }) => { api.baseRefName = "release"; }, ({ api }) => { Object.assign(api, { state: "MERGED", baseRefName: "release" }); }]) {
    const { finish, hub, later } = await accepted(t, "epic");
    hub.fail = "issue comment";
    await assert.rejects(finish(), /final comment unavailable/);
    hub.fail = null;
    const before = structuredClone(hub.pulls);
    change(hub.pulls, later);
    await assert.rejects(finish(), /must be ready or merged from this repository's epic\/demo at/);
    assert.deepEqual([hub.reports, hub.statuses, records.has("run-results/epic")], [[], 0, false]);
    Object.assign(hub.pulls, before);
    hub.pulls.api.state = "MERGED";
    await finish();
    assert.deepEqual([hub.reports.length, records.get("run-results/epic").disposition], [1, "passed"]);
  }
});

test("epic: neither its pictures nor a pull request go out after a pause once somebody has closed its issue, also where one is merged", async (t) => {
  for (const [prepare, wait] of [
    // The pictures go to a branch of their own first.
    [({ origins }) => writeFileSync(join(origins.api, "hooks/pre-receive"), "#!/bin/sh\nexit 1\n", { mode: 0o755 }), ({ origins, pushed }) => (rmSync(join(origins.api, "hooks/pre-receive")), () => assert.deepEqual(pushed("api"), []))],
    [({ hub }) => { hub.fail = "pr ready"; }, ({ hub }) => (Object.assign(hub.pulls.shop, { state: "MERGED" }), hub.fail = null, () => assert.ok(hub.pulls.api.isDraft))],
  ]) {
    const s = await accepted(t, "epic");
    let closed = false;
    beginExecution("epic");
    t.after(() => endExecution("epic"));
    watch("epic", issue, Effect.gen(function* () { if (closed) return yield* Effect.fail(new Error("the issue is closed")); }));
    mkdirSync(join(s.origins.api, "hooks"), { recursive: true });
    prepare(s);
    await assert.rejects(s.finish(), /pre-receive|unavailable/);
    closed = true;
    const holds = wait(s);
    await assert.rejects(s.finish(), /the issue is closed/);
    holds();
    closed = false;
    await s.finish();
    assert.equal(s.hub.reports.length, 1);
  }
});

test("epic: no write to GitHub goes out once somebody has closed its issue, also where GitHub failed for a moment or took one of several", async (t) => {
  for (const [first, then, after] of [["pr create", null, []], ["pr ready", null, ["pr create api"]], [null, "pr ready shop", ["pr create api", "pr ready shop"]]]) {
    const { finish, hub } = await accepted(t, "epic");
    let closed = false;
    beginExecution("epic");
    t.after(() => endExecution("epic"));
    watch("epic", issue, Effect.gen(function* () { if (closed) return yield* Effect.fail(new Error("the issue is closed")); }));
    const { gh } = commands;
    commands.gh = (args, options) => {
      if (args.slice(0, 2).join(" ") !== first || closed) return gh(args, options);
      closed = true;
      return refused("HTTP 503: Service Unavailable");
    };
    hub.wrote = (write) => { closed ||= write === then; };
    await assert.rejects(finish(), /the issue is closed/);
    assert.deepEqual(hub.writes.filter((write) => !write.startsWith("pr edit")), after);
    closed = false;
    commands.gh = gh;
    hub.wrote = () => {};
    await finish();
    assert.deepEqual([hub.pulls.shop.isDraft, hub.pulls.api.isDraft, hub.writes.filter((write) => write.startsWith("pr create"))], [false, false, ["pr create api"]]);
  }
});

test("epic: a branch that somebody moves while GitHub fails for a moment gets no ready pull request", async (t) => {
  const { finish, heads, hub, later } = await accepted(t, "epic");
  beginExecution("epic");
  t.after(() => endExecution("epic"));
  watch("epic", issue, Effect.void);
  const { gh } = commands;
  let looks = 0;
  commands.gh = (args, options) => {
    const answer = gh(args, options);
    if (!args.join(" ").includes("resource(url:") || !args.join(" ").includes("/shop/pull/") || !hub.pulls.api) return answer;
    // After the look at both, right before the change of the first one.
    if (++looks === 4) hub.pulls.shop.headRefOid = later;
    return answer;
  };
  await assert.rejects(finish(), /must be open from this repository's epic\/demo at/);
  assert.deepEqual(hub.writes.filter((write) => write.startsWith("pr ready")), []);
  commands.gh = gh;
  hub.pulls.shop.headRefOid = heads.platform;
  await finish();
  assert.equal(hub.pulls.shop.isDraft, false);
});

test("a push goes nowhere but to the repository of the pull request, also where somebody gives origin another address for it meanwhile", async (t) => {
  const { finish, hub, origins, paths, pushed, tmp } = await accepted(t, "epic");
  const fork = join(tmp, "fork/api.git");
  git(tmp, "clone", "-q", "--bare", origins.api, fork);
  git(paths.api, "remote", "set-url", "--push", "origin", fork);
  await assert.rejects(finish(), /A push from \S+api to its origin goes to \S+fork\/api\.git, and its pull request belongs to \S+o\/api\.git\. Remove the setting remote\.origin\.pushurl there/);
  assert.deepEqual([pushed("api").filter((ref) => ref.startsWith("refs/heads/epic/")), git(fork, "branch", "--list", "epic/*"), hub.pulls.api], [[], "", undefined]);
  // A mirror beside it is the wish of whoever added that.
  git(paths.api, "remote", "set-url", "--add", "--push", "origin", origins.api);
  await finish();
  assert.deepEqual([hub.pulls.api.isDraft, git(fork, "rev-parse", "epic/demo")], [false, hub.pulls.api.headRefOid]);
});

test("a failed epic whose issue somebody closes waits with its drafts until it is open again, and reports any other failure of one", async (t) => {
  const { end, hub, pushed } = ending(t, { tasks: ["api", "platform"] });
  let closed = true;
  beginExecution("e1");
  t.after(() => endExecution("e1"));
  watch("e1", issue, Effect.gen(function* () { if (closed) return yield* Effect.fail(Object.assign(new Error("the issue is closed"), { closed })); }));
  await assert.rejects(end("failed"), /the issue is closed/);
  assert.deepEqual([pushed("shop"), pushed("api"), hub.reports], [[], [], []]);
  closed = false;
  hub.fail = "pr create";
  await end("failed");
  assert.equal(pushed("api").length, 1);
  assert.match(hub.reports.at(-1), /`api`: .*Pull request unavailable/);
});

test("epic: a branch that somebody moved on while the run waited gets no pull request until it is back", async (t) => {
  const { branch, finish, heads, hub, origins } = await accepted(t, "epic");
  hub.fail = "pr create";
  await assert.rejects(finish(), /unavailable/);
  hub.fail = null;
  const later = git(origins.api, "-c", "user.name=t", "-c", "user.email=t@example.org", "commit-tree", `${heads.api}^{tree}`, "-p", heads.api, "-m", "more");
  git(origins.api, "update-ref", `refs/heads/${branch}`, later);
  await assert.rejects(finish(), new RegExp(`epic/demo on GitHub is at ${later} and not at ${heads.api}`));
  assert.equal(hub.pulls.api, undefined);
  git(origins.api, "update-ref", `refs/heads/${branch}`, heads.api);
  await finish();
  assert.deepEqual([hub.pulls.api.headRefOid, hub.pulls.api.isDraft], [heads.api, false]);
});

for (const type of ["epic", "program"]) test(`${type}: a pull request that somebody merges while the next one can't become ready holds nothing back`, async (t) => {
  const { finish, hub, journal } = await accepted(t, type);
  hub.fail = "pr ready";
  await assert.rejects(finish(), /unavailable/);
  assert.deepEqual([hub.pulls.shop.isDraft, hub.pulls.api.isDraft, hub.reports], [false, true, []]);
  hub.pulls.shop.state = "MERGED";
  hub.fail = null;
  await finish();
  assert.deepEqual([hub.pulls.api.isDraft, hub.reports.length], [false, 1]);
  // Nor does it get a second one where T3 has lost the end of the steps about it.
  for (const name of [...journal.keys()].filter((name) => !name.startsWith("comparison-"))) journal.delete(name);
  await finish();
  assert.deepEqual(hub.writes.filter((write) => write.startsWith("pr create")), ["pr create api"]);
});

test("epic: a final comment that goes out again after a fault looks at the pull requests again first", async (t) => {
  const { finish, heads, hub, later } = await accepted(t, "epic");
  const { gh } = commands;
  let down = true;
  commands.gh = (args, options) => {
    if (!down || args[1] !== "comment") return gh(args, options);
    down = false;
    hub.pulls.api.headRefOid = later;
    return refused("HTTP 503");
  };
  await assert.rejects(finish(), /must be ready or merged from this repository's epic\/demo at/);
  assert.deepEqual([hub.reports, records.has("run-results/epic")], [[], false]);
  hub.pulls.api.headRefOid = heads.api;
  await finish();
  assert.equal(hub.reports.length, 1);
});

for (const [what, lose, change] of [
  ["GitHub's reply to its creation got lost", (gh) => (args, options) => args[1] === "create" ? (gh(args, options), refused("reply lost")) : gh(args, options), { state: "CLOSED" }],
  ["T3 lost the end of the step that made it", (gh, journal) => (args, options) => {
    if (args[1] === "ready") journal.delete("gh-pull-api");
    return args[1] === "ready" ? refused("offline") : gh(args, options);
  }, { baseRefName: "release" }],
]) test(`epic: a pull request that a person closed or moved after ${what} gets no second one`, async (t) => {
  const { finish, hub, journal } = await accepted(t, "epic");
  const { gh } = commands;
  commands.gh = lose(gh, journal);
  await assert.rejects(finish(), /reply lost|offline/);
  commands.gh = gh;
  Object.assign(hub.pulls.api, change);
  await assert.rejects(finish(), /must be open from this repository's epic\/demo/);
  assert.deepEqual(hub.writes.filter((write) => write.startsWith("pr create")), ["pr create api"]);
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
      closed: () => Effect.succeed(false), input: { project, worktrees, thread: "owner" }, settings, refs: {}, id: "e1", run: { id: "e1" }, issue, branch, planned: places.platform.base,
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
    closed: () => Effect.succeed(false), input: { project: at.paths.platform }, settings, refs: {}, id: "e1", run: { id: "e1" }, issue, branch, planned: heads.platform, task: "build", headline: "build",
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
