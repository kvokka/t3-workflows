// Retry setup in real worktrees through the entry points of an epic and a program, without T3.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { git } from "../support/runtime.mjs";
import { sandbox } from "../support/repos.mjs";

const { dir: tmp, repo, cleanup } = sandbox("worktree-setup");
after(cleanup);
const { configOf, removeWorktree, worktreeOf } = await import("../../workflows/src/runs/worktrees.mjs");
const { rulesOf, rulesText, topicsOf } = await import("../../workflows/src/epic/rules.mjs");
const { worktreesIn } = await import("../../workflows/src/project/map.mjs");
const { setupOf } = await import("../../workflows/src/program/places.mjs");

const root = repo("product", { files: { ".gitignore": "attempts\nready\n", "t3.json": JSON.stringify({ scripts: [
  { name: "ci", command: "true" },
  { name: "first", command: "echo first >> attempts", runOnWorktreeCreate: true },
  { name: "setup", command: "echo setup >> attempts && test -f ready", runOnWorktreeCreate: true },
] }) } });
const config = (value) => {
  writeFileSync(join(root, "epic.json"), typeof value === "string" ? value : JSON.stringify(value));
  git(root, "add", "epic.json");
  git(root, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", "map");
};
const setup = (branch, base, id, resume) => setupOf(root, branch, base, id, resume, "https://github.com/o/product/issues/1").run();
process.env.PATH = `${tmp}:${process.env.PATH}`;
writeFileSync(join(tmp, "t3"), "#!/bin/sh\nexit 77\n", { mode: 0o755 });
// GitHub keeps the comments on the program's issue: the starting commits of its branches.
writeFileSync(join(tmp, "said"), "");
writeFileSync(join(tmp, "gh"), `#!/bin/sh
cd "${tmp}"
if test "$1 $2" = "issue comment"; then jq -n --arg body "$5" '{body: $body, viewerDidAuthor: true}' >> said
else jq -s '{data: {resource: {comments: {nodes: ., pageInfo: {hasNextPage: false}}}}}' said
fi`, { mode: 0o755 });
git(root, "config", "core.hooksPath", "/dev/null");
const head = git(root, "rev-parse", "HEAD");
const entry = { path: "." };
let kept; // the program's setup on a map of its own

test("a root without an epic.json has no map", async () => {
  await assert.rejects(configOf(root).run(), /no readable epic.json/);
});

for (const workflow of ["epic", "program"]) {
  test(`a worktree of the ${workflow} runs the committed setup again until it passes, then never again, and stays its own`, async () => {
    const branch = `${workflow}/test`;
    const path = join(tmp, ".t3", "worktrees", "product", `${workflow}-test`);
    const prepare = (resume) => workflow === "epic" ? worktreeOf(root, branch, head, undefined, { id: workflow }).run() : setup(branch, "main", workflow, resume);
    await assert.rejects(prepare(), /setup in .* exited 1/);
    // A local edit left while setup was paused cannot replace the committed commands.
    writeFileSync(join(path, "t3.json"), '{"scripts":[{"name":"setup","command":"echo wrong >> attempts","runOnWorktreeCreate":true}]}');
    await assert.rejects(prepare(), /Working files differ .*t3.json/);
    git(path, "restore", "t3.json");
    writeFileSync(join(path, "ready"), "");
    const result = workflow === "epic"
      ? { path, base: head, created: true }
      : { worktree: path, roadmap: "engineering/roadmap.md", left: null, bases: { root: head }, planning: { root: head }, repos: {}, places: { root: path }, loop: true };
    assert.deepEqual(await prepare(), result);
    git(root, "worktree", "lock", "--reason", "owner", path);
    assert.deepEqual(await prepare(), result);
    assert.ok((await worktreesIn(root)).some((entry) => entry.path === path && entry.lock === "owner"));
    assert.equal(readFileSync(join(path, "attempts"), "utf8"), "first\nsetup\nfirst\nsetup\n");
    if (workflow === "program") {
      // A borrowed checkout can move onto the branch even when its hook fails.
      const borrow = () => worktreeOf(root, "epic/build001", head, path, { id: workflow }).run();
      const hook = join(tmp, "post-checkout");
      git(root, "config", "core.hooksPath", tmp);
      writeFileSync(hook, '#!/bin/sh\necho failed >&2\nexit 9\n', { mode: 0o755 });
      for (let i = 0; i < 2; i++) await assert.rejects(borrow(), /failed/);
      writeFileSync(hook, '#!/bin/sh\necho fixed >> attempts\n');
      for (let i = 0; i < 2; i++) assert.deepEqual(await borrow(), { path, base: head, created: false });
      assert.equal(readFileSync(join(path, "attempts"), "utf8"), "first\nsetup\nfirst\nsetup\nfixed\n");
      assert.equal(git(path, "branch", "--show-current"), "epic/build001");
      T3.runs = () => Effect.succeed([]);
      const resume = {
        roadmap: result.roadmap, repos: {}, heads: { root: head },
        builds: [{ id: "build001", workflow: "epic", key: "test/m1" }],
      };
      await assert.rejects(prepare(), /Unexpected branch/);
      git(path, "branch", "personal-work");
      writeFileSync(hook, '#!/bin/sh\ngit symbolic-ref HEAD refs/heads/personal-work\n');
      await assert.rejects(prepare(resume), /personal-work/);
      git(root, "config", "core.hooksPath", "/dev/null");
      git(path, "switch", "epic/build001");
      assert.deepEqual(await prepare(resume), result);
      assert.equal(git(path, "branch", "--show-current"), branch);
      assert.equal(readFileSync(join(path, "attempts"), "utf8"), "first\nsetup\nfirst\nsetup\nfixed\n");
    } else {
      const remove = () => removeWorktree({ path: root, worktree: path, head }, branch, workflow).run();
      git(root, "worktree", "unlock", path);
      git(path, "switch", "--detach");
      await assert.rejects(remove(), /Cannot confirm ownership/);
      git(path, "switch", "-qc", "other");
      await assert.rejects(remove(), /Cannot confirm ownership/);
      git(path, "switch", branch);
      git(root, "worktree", "remove", path);
      git(root, "worktree", "add", path, branch);
      await assert.rejects(remove(), /Cannot confirm ownership/);
      await assert.rejects(prepare(), /was not created/);
      assert.equal(git(path, "branch", "--show-current"), branch);
    }
  });
}

test("a worktree the owner made at the program's path is left as it is, and the program gets no branch", async () => {
  const foreign = join(tmp, ".t3", "worktrees", "product", "program-foreign");
  git(root, "worktree", "add", "-b", "owner", foreign);
  writeFileSync(join(foreign, "pending"), "editing");
  await assert.rejects(setup("program/foreign", "main", "next"), /was not created/);
  assert.equal(git(foreign, "status", "--porcelain"), "?? pending");
  assert.equal(git(foreign, "stash", "list"), "");
  assert.equal(git(root, "branch", "--list", "program/foreign"), "");
});

test("the map is read at the commit asked for, and the program's branch above keeps the one it started with", async () => {
  config({ repos: { root: entry }, roadmap: "plan.md" });
  const base = git(root, "rev-parse", "HEAD");
  assert.deepEqual(await configOf(root).run(), { repos: { root: { path: root, about: "", base } } });
  // A retry cannot switch a supplied checkout to a branch left at another commit.
  git(root, "branch", "epic/stale", head);
  await assert.rejects(worktreeOf(root, "epic/stale", base, root, { id: "stale" }).run(), /epic\/stale .* is no longer at/);
  assert.equal(git(root, "branch", "--show-current"), "main");
  kept = await setup("program/test", undefined, "program");
  assert.equal(kept.loop, true);
  assert.equal(kept.roadmap, "engineering/roadmap.md"); // the branch has its own map
  config({ repos: { root: { ...entry, ci: "./ci" } } });
  await assert.rejects(configOf(root).run(), /only in its t3.json/);
  config('{"repos":{"root":{"path":"."},"root":{"path":"."}}}');
  await assert.rejects(configOf(root).run(), /duplicate key/);
  assert.equal((await configOf(root, base).run()).repos.root.path, root);
  assert.equal((await setup("program/test", base, "program")).roadmap, "engineering/roadmap.md");
  await assert.rejects(configOf(root, head).run(), /no readable epic.json/);
});

test("that program's root worktree gives the shared rules, the overview and the topics chosen, and names the others by their `When:`", async () => {
  const system = join(kept.worktree, "engineering", "system");
  mkdirSync(join(system, "rules"), { recursive: true });
  writeFileSync(join(system, "rules.md"), "shared rule");
  writeFileSync(join(system, "overview.md"), "area map");
  writeFileSync(join(system, "rules", "checks.md"), "When: editing CI\ncheck details");
  const stand = join(system, "rules", "stand.md");
  for (const header of ["", "When:", "When:   ", "When: \t", "When: \u00a0"]) {
    writeFileSync(stand, `${header}\r\nstand details`);
    await assert.rejects(topicsOf(kept.worktree).run(), /stand.md has no line "When:/);
  }
  writeFileSync(stand, "# Stand\r\nWhen:   running the system \t\r\nstand details");
  assert.deepEqual((await topicsOf(kept.worktree).run()).map((t) => [t.name, t.when]),
    [["checks", "editing CI"], ["stand", "running the system"]]);
  const task = rulesText(await rulesOf(kept.worktree).run(), ["checks"], kept.worktree, kept.bases.root);
  assert.match(task, /shared rule[^]*area map[^]*check details/);
  assert.ok(task.includes(kept.worktree));
  assert.match(task, /engineering\/system\/rules\/stand.md[^]*running the system/);
  assert.doesNotMatch(task, /stand details/);
});

test("a map whose names, paths or worktree folders collide, or whose repos are a list, is refused before a branch is made", async () => {
  config({ repos: { alias: { path: "." } } });
  await assert.rejects(setup("program/invalid"), /the name "root" and the path "\." go together/);
  config({ repos: { root: entry, api: { path: "../other/product" } } });
  await assert.rejects(configOf(root).run(), /root .*product\) and api .*other\/product\) share the worktree folder/);
  const api = join(tmp, "o", "api");
  mkdirSync(api);
  git(api, "init", "-q");
  config({ repos: { root: entry, "api-v2": { path: "../api" }, api_v2: { path: "../other" } } });
  await assert.rejects(configOf(root).run(), /EPIC_REPO_API_V2/);
  config({ repos: { root: entry, api: { path: "../api" }, alias: { path: "../api/." } } });
  await assert.rejects(configOf(root).run(), /share the worktree folder/);
  // An array index would pass the name check and give the neighbour a loop named "0".
  config({ repos: [{ name: "service", path: "../api" }] });
  await assert.rejects(configOf(root).run(), /repos must be an object keyed by repository name/);
  config({ repos: [{ name: "root", path: "." }, { name: "service", path: "../api" }] });
  await assert.rejects(setup("program/invalid"), /repos must be an object keyed by repository name/);
  config({ repos: { root: entry, service: { path: "../api" }, billing: { path: "../payments/api" } } });
  await assert.rejects(setup("program/collision"), /service .*\/api\) and billing .*payments\/api\) share the worktree folder/);
  assert.equal(git(root, "branch", "--list", "program/collision"), "");
});
