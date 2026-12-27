// What goes to GitHub at the end of a program and of an epic, and where to, while people and GitHub itself get in the way. How it goes otherwise: pulls.test.mjs.
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { accepted, issue } from "../support/pulls.mjs";
import { commands, git, refused } from "../support/runtime.mjs";

const { beginExecution, endExecution, watch } = await import("../../workflows/src/engine/executions.mjs");
const { draftsAgain } = await import("../../workflows/src/github/pulls.mjs");
const { accessOf } = await import("../../workflows/src/project/host.mjs");
const { reporting } = await import("../../workflows/src/program/github.mjs");
const { publishHeads } = await import("../../workflows/src/program/publish.mjs");

test("epic: no write to GitHub goes out once somebody has closed its issue, also where GitHub failed for a moment or took one of several", async (t) => {
  for (const [first, then, after] of [["pr create", null, []], ["pr ready", null, ["pr create api"]], [null, "pr ready shop", ["pr create api", "pr ready shop"]]]) {
    const { finish, hub } = await accepted(t, "epic");
    let closed = false;
    beginExecution("epic");
    t.after(() => endExecution("epic"));
    watch("epic", issue, Effect.sync(() => closed), () => new Error("the issue is closed"));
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
  watch("epic", issue, Effect.succeed(false), () => new Error("closed"));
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

test("no more work of a program goes to a pull request that somebody gave another target, or once its issue is closed", async (t) => {
  const { finish, hub, paths } = await accepted(t, "program");
  await finish();
  let closed = true;
  beginExecution("later");
  t.after(() => endExecution("later"));
  watch("later", issue, Effect.sync(() => closed), () => new Error("the issue is closed"));
  const again = (heads) => draftsAgain("later", "program/demo", [paths.platform, paths.api], issue, heads).run();
  await assert.rejects(again(), /the issue is closed/);
  assert.deepEqual([hub.pulls.shop.isDraft, hub.pulls.api.isDraft], [false, false]);
  closed = false;
  const address = git(paths.api, "remote", "get-url", "origin");
  await accessOf([paths.platform, paths.api], { pushes: true, run: "later" }).run();
  git(paths.api, "remote", "set-url", "origin", join(address, "../../fork/api.git"));
  await assert.rejects(again(), /The origin of \S+api was \S*o\/api when the run began/);
  git(paths.api, "remote", "set-url", "origin", address);
  assert.deepEqual([hub.pulls.shop.isDraft, hub.pulls.api.isDraft], [false, false]);
  hub.pulls.api.baseRefName = "release";
  await assert.rejects(again(), /o\/api\/pull\/\d must be open from this repository's program\/demo at \w+ into its default branch/);
  hub.pulls.api.baseRefName = "main";
  assert.deepEqual(await again({ [paths.platform]: hub.pulls.shop.headRefOid, [paths.api]: hub.pulls.api.headRefOid }), []); // nothing more goes to these
  assert.deepEqual(await again(), [hub.pulls.shop.url, hub.pulls.api.url]);
  assert.deepEqual([hub.pulls.shop.isDraft, hub.pulls.api.isDraft], [true, true]);
  assert.deepEqual(await again(), []);
});

test("the platform goes first to GitHub, also beside a member with a number for a name", async (t) => {
  const { heads, journal, program, run } = await accepted(t, "program");
  const { bases, places, worktree } = program.setup;
  const setup = { worktree, places, repos: { 1: places.api }, bases: { platform: bases.platform, 1: bases.api } };
  await run(reporting({ ...program, setup, accepted: { platform: heads.platform, 1: heads.api } }).publish("early"));
  assert.deepEqual([...journal.keys()].filter((name) => name.startsWith("gh-branch-early-")), ["gh-branch-early-platform", "gh-branch-early-1"]);
});

test("no repository gets more work of a program while GitHub refuses to take one pull request back to draft", async (t) => {
  const { finish, heads, origins, program, run, paths } = await accepted(t, "program");
  await finish();
  git(paths.platform, "commit", "-q", "--allow-empty", "-m", "docs: more");
  const { gh } = commands;
  commands.gh = (args, options) => args[1] === "ready" && args.includes("--undo") ? refused("unavailable") : gh(args, options);
  const said = await run(reporting({ ...program, input: { ...program.input, program: "demo" }, accepted: { platform: git(paths.platform, "rev-parse", "HEAD"), api: heads.api } }).publish("more"));
  assert.match(said, /unavailable/);
  assert.equal(git(origins.shop, "rev-parse", "program/demo"), heads.platform);
});

// Each push of more work of a program, as it finds the pull requests. Somebody makes both ready while the first push to `failing` waits for GitHub, which
// fails for a moment.
for (const [what, publish] of [
  ["its plan", ({ program, run }, later) => run(reporting({ ...program, input: { ...program.input, program: "demo" }, accepted: later }).publish("more"))],
  ["a milestone", ({ branch, paths, program }, later) => {
    const { unready } = reporting({ ...program, input: { ...program.input, program: "demo" } });
    return publishHeads("program", branch, ["platform", "api"].map((repo) => ({ repo, path: paths[repo], head: later[repo] })), paths, unready()).run();
  }],
]) for (const failing of ["platform", "api"]) for (const back of [true, false])
  test(`a second push of ${what} to ${failing} ${back ? "goes out once" : "stays here while GitHub refuses that"} each pull request that somebody made ready meanwhile is a draft again`, async (t) => {
    const scene = await accepted(t, "program");
    const { finish, heads, hub, origins, paths } = scene;
    await finish();
    const later = { ...heads };
    for (const repo of ["platform", "api"]) {
      git(paths[repo], "commit", "-q", "--allow-empty", "-m", "docs: more");
      later[repo] = git(paths[repo], "rev-parse", "HEAD");
    }
    const { gh, on } = commands, seen = [];
    t.after(() => { commands.on = on; });
    let refusing = false;
    commands.gh = (args, options) => refusing && args[1] === "ready" && args.includes("--undo") ? refused("unavailable") : gh(args, options);
    commands.on = (file, args, options) => {
      if (file !== "git" || args[0] !== "push") return on?.(file, args, options);
      const repo = Object.keys(paths).find((name) => paths[name] === options.cwd);
      seen.push([repo, hub.pulls.shop.isDraft, hub.pulls.api.isDraft]);
      if (repo !== failing || seen.filter(([name]) => name === failing).length > 1) return;
      hub.pulls.shop.isDraft = hub.pulls.api.isDraft = false;
      refusing = !back;
      return refused("remote: HTTP 503: Service Unavailable");
    };
    const said = await publish(scene, later).catch(({ message }) => message);
    const at = (repo) => git(origins[repo === "platform" ? "shop" : repo], "rev-parse", "program/demo");
    if (back) assert.deepEqual([at("platform"), at("api")], [later.platform, later.api]);
    else assert.deepEqual([at(failing), String(said).includes("unavailable")], [heads[failing], true]);
    for (const push of seen) assert.deepEqual(push.slice(1), [true, true], JSON.stringify(seen));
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
