// An accepted milestone of two repositories merged, pushed to both origins and closed, with a failure at each step, and
// what a run on this T3 or a new one finds of it afterwards.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { after, test } from "node:test";
import { fakeGitHub } from "../support/github.mjs";
import { keepSettings, signedBody, signedIssue } from "../support/records.mjs";
import { GATE, mapOf, provenTo, sandbox, submoduleGone } from "../support/repos.mjs";
import { commands, git, records, refused, replay } from "../support/runtime.mjs";

const { settle } = await import("../../workflows/src/program/merge.mjs");
const { setupOf } = await import("../../workflows/src/program/places.mjs");
const { resumeOf } = await import("../../workflows/src/program/resume.mjs");
const { inspectPair } = await import("../../workflows/src/evidence/comparison.mjs");
const { settingsFrom } = await import("../../workflows/src/settings/file.mjs");

const issue = "https://github.com/o/shop/issues/1";
const ticket = "https://github.com/o/shop/issues/2";
const branch = "program/aaaa";
const deferred = { qa: [{ id: "download", action: "Verify UTF-8 download" }], e2e: { write: "", run: { mode: "named", names: ["legacy_csv"] } } };
const folders = [];
after(() => folders.forEach((cleanup) => cleanup()));
commands.runs.resume = { run: { status: "paused", endedAt: null }, steps: [] };
T3.runs = () => Effect.succeed([]);

// The platform `shop` and its member `api`, built on `epic/bbbb` in their main checkouts and accepted at `heads`, with
// the program's issue and the open milestone under it on GitHub. `settle(more)` decides on the milestone, again after a
// failure. `sealed`: the settings name an identity. `member`: the name the map gives to the second repository.
const shop = async ({ sealed = false, member = "api" } = {}) => {
  records.clear();
  delete process.env.T3CODE_HOME;
  commands.sealed = undefined;
  const { dir, repo, cleanup } = sandbox("publish");
  folders.push(cleanup);
  const hub = fakeGitHub("https://github.com/o/shop");
  hub.issue(issue);
  const platform = repo("shop", { files: { "t3.json": GATE, "engineering/platform.toml": mapOf("api").replace("api =", `${member} =`) }, origin: true });
  const api = repo("api", { files: { "t3.json": GATE }, origin: true });
  const paths = { platform, [member]: api }, origins = { platform: `${platform}.git`, [member]: `${api}.git` };
  const settings = settingsFrom(sealed ? '[commands]\nidentity = "key"' : "", join(dir, "settings.toml"));
  const { identity } = settings.commands;
  const own = (address, body, fields) => hub.issue(address, { body: identity ? signedIssue(identity, address, body) : body, viewerDidAuthor: true, parent: issue, ...fields });
  const milestone = own(ticket, "<!-- t3 program aaaa m1 -->", { title: "Export" });
  for (const run of ["first", "abcd"]) keepSettings(run, identity);
  const initial = await setupOf(platform, branch, "main", "first", undefined, issue, { identity }).run();
  const repos = [], heads = {};
  for (const [name, path] of Object.entries(paths)) {
    git(path, "worktree", "remove", initial.places[name]);
    provenTo(path, branch);
    git(path, "switch", "-qc", "epic/bbbb");
    git(path, "commit", "--allow-empty", "-qm", name);
    heads[name] = git(path, "rev-parse", "HEAD");
    repos.push({ path, repo: name, head: heads[name] });
    git(path, "config", "push.followTags", "true");
    git(path, "tag", "-a", "demo", "-m", "local release");
  }
  const history = replay();
  const hooks = join(api, ".git", "hooks");
  git(api, "config", "core.hooksPath", hooks);
  return {
    dir, hub, own, milestone, paths, origins, initial, repos, heads, history, identity,
    comments: milestone.comments, records: hub.issues.get(issue).comments,
    // A hook of the member's checkout, or none any more.
    hook: (name, script) => script ? writeFileSync(join(hooks, name), `#!/bin/sh\n${script}\n`, { mode: 0o755 }) : rmSync(join(hooks, name)),
    published: (name) => git(origins[name], "branch", "--list", branch) !== "",
    settle: (more) => history.run(settle({
      input: { project: platform }, settings, id: "aaaa", run: { id: "abcd" }, issue, ticket, branch, n: 1, m: "m1",
      end: (reason) => Effect.fail(new Error(reason)), setup: { places: paths, repos: { [member]: api } },
      stored: { repos, branch: "epic/bbbb", ...more }, milestone: { title: "Export" },
      outcome: "not checked", passed: false, fell: true, deferred, shows: ["PRIVATE-log"],
    })),
  };
};
// The origin of the member refuses the push, after the platform's went through; `heal()` ends that.
const halfway = async (options) => {
  const s = await shop(options);
  git(s.origins.api, "config", "core.hooksPath", join(s.origins.api, "hooks"));
  const hook = join(s.origins.api, "hooks", "pre-receive");
  writeFileSync(hook, "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  await assert.rejects(s.settle(), /pre-receive hook declined/);
  return { ...s, heal: () => rmSync(hook) };
};
// The same program on another machine, which has a clone of each origin. `resume(id)` is what a run there goes on with.
const elsewhere = (s) => {
  process.env.HOME = join(s.dir, "new");
  mkdirSync(join(s.dir, "data"));
  process.env.T3CODE_HOME = join(s.dir, "link");
  symlinkSync(join(s.dir, "data"), process.env.T3CODE_HOME);
  for (const origin of Object.values(s.origins)) git(s.dir, "clone", "-q", "--single-branch", origin, join(s.dir, "new/o", basename(origin, ".git")));
  const platform = join(s.dir, "new/o/shop");
  return { platform, api: join(s.dir, "new/o/api"),
    resume: (id = "resume") => resumeOf("aaaa", branch, platform, undefined, issue, [], id, { identity: s.identity }).run(),
    setup: (resumed, base) => setupOf(platform, branch, base, "resume", resumed, issue, { identity: s.identity }).run() };
};

test("setup records the starting commits once on the program's issue, which hold whatever base is given later, and an edited record holds nothing", async () => {
  const s = await shop();
  assert.equal(s.records.length, 1);
  await s.settle();
  const t3 = elsewhere(s);
  await t3.resume();
  git(t3.platform, "switch", "-qc", "inspect", branch);
  git(t3.platform, "branch", "-f", "main", branch);
  for (const base of [undefined, "main"]) assert.deepEqual((await t3.setup(undefined, base)).bases, s.initial.bases);
  assert.equal(s.records.length, 1);
  s.records[0].lastEditedAt = "now";
  await assert.rejects(t3.setup(undefined, "main"), /Missing starting commit/);
});

test("a member whose short name has capitals is found again by the records on GitHub", async () => {
  const s = await shop({ member: "Api" });
  await s.settle();
  assert.equal((await elsewhere(s).resume()).milestone, 2);
});

test("a closing record too long for GitHub stops the merge before a branch moves or a comment is written", async () => {
  const s = await shop({ sealed: true });
  await assert.rejects(s.settle({ rest: "я".repeat(30_000) }), /closing record.*exceeds/);
  s.history.journal.clear();
  commands.sealed = 40_000;
  await assert.rejects(s.settle(), /closing record.*exceeds/);
  for (const [name, path] of Object.entries(s.paths)) {
    assert.equal(git(path, "rev-parse", branch), s.initial.bases[name]);
    assert.ok(!s.published(name));
  }
  assert.equal(s.comments.length, 0);
});

test("a last repository that left its reviewed commit blocks even the first fast-forward", async () => {
  const s = await shop();
  git(s.paths.api, "commit", "--allow-empty", "-qm", "unreviewed");
  await assert.rejects(s.settle(), /api: expected epic.*found/);
  assert.equal(git(s.paths.platform, "rev-parse", branch), s.initial.bases.platform);
});

test("a hook that leaves an edit at the switch stops the merge there, and one at the fast-forward stops it before anything is pushed", async () => {
  const s = await shop();
  const { platform, api } = s.paths;
  s.hook("post-checkout", "touch dirty");
  await assert.rejects(s.settle(), /1 uncommitted paths/);
  assert.equal(git(platform, "rev-parse", branch), s.heads.platform);
  assert.equal(git(api, "branch", "--show-current"), branch);
  assert.equal(git(api, "rev-parse", branch), s.initial.bases.api);
  s.hook("post-checkout");
  rmSync(join(api, "dirty"));
  s.hook("post-checkout", `test "$(git rev-parse HEAD)" != ${s.heads.api} || touch dirty`);
  await assert.rejects(s.settle(), /1 uncommitted paths/);
  assert.equal(git(api, "rev-parse", branch), s.heads.api);
  assert.ok(!s.published("platform"));
});

test("a merge waits while the folder of a submodule that becomes a file has something in it, and takes the milestone once that has moved", async () => {
  const s = await shop();
  const { api } = s.paths;
  git(api, "switch", "-q", branch);
  // The merge before this attempt stopped after its switch.
  s.repos[1].head = submoduleGone(api);
  git(api, "branch", "-f", "epic/bbbb", s.repos[1].head);
  await assert.rejects(s.settle(), /Git would write over part in \S+, and has no copy of it\. Move it away and leave an empty folder in its place, then resume the run/);
  assert.deepEqual([readFileSync(join(api, "part/local"), "utf8"), s.published("api")], ["mine", false]);
  rmSync(join(api, "part/local"));
  await s.settle();
  assert.deepEqual([readFileSync(join(api, "part"), "utf8"), s.published("api")], ["theirs", true]);
});

test("a worktree replaced while the one before it is switched stays on its branch", async () => {
  const s = await shop();
  const { platform, api } = s.paths;
  git(platform, "config", "core.hooksPath", join(platform, ".git", "hooks"));
  writeFileSync(join(platform, ".git", "hooks", "post-checkout"), `#!/bin/sh\nrm -f '${api}/.git/t3-workflow'\n`, { mode: 0o755 });
  await assert.rejects(s.settle(), /api was not created by program\/aaaa, so nothing in it changes/);
  assert.equal(git(api, "branch", "--show-current"), "epic/bbbb");
});

test("a switch between branches at one commit needs its checkout hook to pass, at each retry", async () => {
  const s = await shop();
  const { api } = s.paths;
  git(api, "branch", "-f", branch, s.heads.api);
  s.hook("post-checkout", "echo called >>.git/calls\nexit 9");
  for (let i = 1; i <= 2; i++) {
    await assert.rejects(s.settle(), /git switch .* exited/);
    assert.equal(git(api, "branch", "--show-current"), branch);
    assert.equal(readFileSync(join(api, ".git", "calls"), "utf8"), "called\n".repeat(i));
    assert.ok(existsSync(join(api, ".git", "t3-switch")));
    assert.ok(!s.published("platform"));
    assert.equal(s.milestone.state, "OPEN");
  }
  s.hook("post-checkout");
  assert.equal((await s.settle()).choice, "merge");
  assert.ok(!existsSync(join(api, ".git", "t3-switch")));
});

test("a push the last origin refuses leaves the first one published, with no tag, no closing record and the milestone open, as a new T3 finds it", async () => {
  const s = await halfway({ sealed: true });
  assert.equal(git(s.origins.platform, "rev-parse", branch), s.heads.platform);
  assert.equal(git(s.paths.api, "rev-parse", branch), s.heads.api);
  assert.ok(!s.published("api"));
  assert.equal(git(s.origins.platform, "tag"), "");
  assert.deepEqual([s.comments.length, s.milestone.state], [0, "OPEN"]);
  records.clear();
  const t3 = elsewhere(s);
  const open = await t3.resume();
  assert.equal(open.milestone, 1);
  // A commit made after that run read the history waits for whoever made it.
  const { places } = await t3.setup(open);
  git(places.api, "commit", "-qm", "another commit", "--allow-empty");
  await assert.rejects(t3.setup(open), /^Error: program\/aaaa in \S+api moved from \w+ to \w+ while .*run t3 workflow resume resume\. To build on \w+, cancel this run/);
});

test("the replay keeps a later commit of the first origin, closes the milestone only with every head on its origin, and writes one closing record with nothing private in it", async () => {
  const s = await shop({ sealed: true });
  const { platform, api } = s.paths;
  const pair = { base: s.initial.bases.api, head: s.heads.api, format: "txt", description: "Export adds headers" };
  writeFileSync(join(s.dir, "before.txt"), "1");
  writeFileSync(join(s.dir, "after.txt"), "id\n1");
  s.repos[1].comparison = await inspectPair(s.dir, pair, pair.base, pair.head).run();
  s.hub.on = (args, go) => args[1] === "close" ? refused("interrupted") : go();
  await assert.rejects(s.settle(), /interrupted/);
  git(platform, "commit", "--allow-empty", "-qm", "owner");
  git(platform, "push", "-q", "origin", branch);
  const later = git(platform, "rev-parse", branch);
  s.hub.on = null;
  git(s.origins.api, "update-ref", "-d", `refs/heads/${branch}`);
  await assert.rejects(s.settle(), /api: .* must be reachable/);
  assert.equal(s.milestone.state, "OPEN");
  git(api, "push", "-q", "origin", branch);
  assert.equal((await s.settle()).choice, "merge");
  assert.equal(s.milestone.state, "CLOSED");
  assert.equal(git(s.origins.platform, "rev-parse", branch), later);
  assert.equal(git(s.origins.api, "rev-parse", branch), s.heads.api);
  assert.equal(s.comments.length, 1);
  const closing = s.comments[0].body;
  const proof = Buffer.from(closing.trimEnd().split(" ").at(-2), "base64").toString();
  assert.doesNotMatch(closing + proof, /PRIVATE-log|UTF-8 download|legacy_csv/);
  assert.ok(!proof.includes(s.dir));
  assert.deepEqual(JSON.parse(proof).heads[1].pair, { ...pair, sha: git(s.origins.api, "rev-parse", "shots/program/aaaa/abcd") });
});

test("a program gone on with elsewhere belongs to one run there, which goes on once the milestone is settled", async () => {
  const s = await halfway({ sealed: true });
  const t3 = elsewhere(s);
  await t3.setup(await t3.resume());
  s.heal();
  await s.settle();
  await assert.rejects(t3.resume("competitor"), /belongs to run resume/);
  assert.equal(git(t3.api, "rev-parse", branch), s.initial.bases.api);
  assert.equal((await t3.resume()).milestone, 2);
  assert.equal(git(t3.api, "rev-parse", branch), s.heads.api);
});

test("checks a merged milestone owes are sealed in its closing record with an identity, so a new T3 plans with them, also after a drop", async () => {
  const s = await shop({ sealed: true });
  await s.settle();
  records.clear();
  const t3 = elsewhere(s);
  const next = await t3.resume();
  assert.deepEqual([next.milestone, next.deferred], [2, deferred]);
  const second = s.own(ticket + "0", "<!-- t3 program aaaa m2 -->");
  const replanned = await t3.resume();
  assert.deepEqual([replanned.attempt, replanned.deferred], [2, deferred]);
  // Planned again a second time: the attempt before left its word on the milestone's issue, and a branch each.
  s.hub.comment(second.url, signedBody(s.identity, second.url, "<!-- t3 program aaaa m2.2 again -->"), { forged: true });
  const third = await t3.resume();
  assert.deepEqual([third.attempt, third.builds.map((r) => r.key)], [3, ["aaaa/m2.2", "aaaa/m2"]]);
  second.comments.pop();
  Object.assign(second, { state: "CLOSED", stateReason: "NOT_PLANNED" });
  const dropped = await t3.resume();
  assert.deepEqual([dropped.milestone, dropped.deferred], [3, deferred]);
});

test("without an identity the owed checks stay in the T3 that merged the milestone, and a recovery elsewhere, which can prove no record, refuses and says what to do", async () => {
  const s = await shop();
  await s.settle();
  const closing = s.comments[0].body;
  const { owed } = JSON.parse(Buffer.from(closing.trimEnd().split(" ").at(-2), "base64"));
  assert.deepEqual(owed, { kept: true });
  const here = await resumeOf("aaaa", branch, s.paths.platform, undefined, issue, [], "resume").run();
  assert.deepEqual([here.milestone, here.deferred], [2, deferred]);
  records.clear();
  const t3 = elsewhere(s);
  await assert.rejects(t3.resume(), /This T3 server wrote no record of program\/aaaa on .*issues\/1 and cannot prove those it finds there\. Name the SSH key/);
  assert.equal(git(t3.platform, "branch", "--list", branch), "");
});

test("a local ref is no proof: an origin branch that is gone, behind or diverged blocks the recovery", async () => {
  const s = await shop();
  await s.settle();
  const { api } = s.paths;
  const t3 = elsewhere(s);
  await t3.resume();
  git(s.origins.api, "update-ref", "-d", `refs/heads/${branch}`);
  await assert.rejects(t3.resume(), /api: .* must be reachable/);
  git(api, "push", "-q", "origin", `main:refs/heads/${branch}`);
  await assert.rejects(t3.resume(), /api: .* must be reachable/);
  git(api, "switch", "-q", "main");
  git(api, "commit", "--allow-empty", "-qm", "other");
  git(api, "push", "-q", "origin", `main:refs/heads/${branch}`);
  await assert.rejects(t3.resume(), /diverged/);
  assert.equal(git(t3.api, "rev-parse", branch), s.heads.api);
});
