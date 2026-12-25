// The check before a run (bin/check-project.mjs), whole, as its user runs it in a project: with a home of its own.
// Small scripts that refuse everything but a read play `t3`, `gh`, `claude` and the plugin of Engineering Principles.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { GATE, mapOf, sandbox } from "../support/repos.mjs";
import { git } from "../support/runtime.mjs";

const TOOL = join(import.meta.dirname, "../../workflows/bin/check-project.mjs");
const CONNECTED = 'platform = "o/shop"\nplatformPath = "../shop"\n';
const STAND = '{"scripts":[{"name":"ci","command":"make check"},{"name":"stack-up","command":"up"},{"name":"stack-down","command":"down"}]}';

// The platform `o/shop` with the member `o/api`, and everything a run needs of T3, GitHub and the plugin. `check(args)`
// runs the tool in the platform's checkout: its exit code, its lines by what they are about, and its errors.
const ready = (t) => {
  const { dir, repo, cleanup } = sandbox("check-project");
  t.after(cleanup);
  const write = (path, text, mode) => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text, { mode });
  };
  const at = (...parts) => join(dir, ...parts);
  const shop = repo("shop", { files: { "t3.json": STAND, "engineering/platform.toml": mapOf("api"), "engineering/docs/platform/overview.md": "The shop calls the API.", "PRD.md": "# Shop\n" }, origin: true });
  const api = repo("api", { files: { "t3.json": GATE, ".engineering-principles.toml": CONNECTED, "mise.toml": '[env]\nCI_BUDGET_SECONDS = "90"\n' }, origin: true });
  write(at("bin/t3"), `#!/bin/sh
test "$1 $2 $3 $5" = "thread list --project --json" && grep -qxF "$4" '${at("registered")}' && echo '[]' && exit
echo "No project at $4" >&2; exit 1\n`, 0o755);
  write(at("bin/gh"), `#!/bin/sh
case "$*" in
  "repo view --json nameWithOwner,viewerPermission") cat '${at("repository")}';;
  "api -H "*" repos/{owner}/{repo}/contents/engineering/trusted-users.toml")
    test -e '${at("trusted")}' && exec cat '${at("trusted")}'
    echo '{"message":"Not Found"}'; echo "gh: Not Found (HTTP 404)" >&2; exit 1;;
  *) echo "unexpected gh $*" >&2; exit 1;;
esac\n`, 0o755);
  write(at("bin/claude"), `#!/bin/sh\ntest "$*" = "plugin list --json" && cat '${at("plugins")}'\n`, 0o755);
  write(at("plugins"), JSON.stringify([{ id: "engineering-principles@o", enabled: true, installPath: at("plugin") }]));
  write(at("plugin/hooks/session/start.py"), 'print(\'{"interfaceVersion": 1, "split": []}\')\n');
  write(at("registered"), `${shop}\n${api}\n`);
  write(at("repository"), '{"nameWithOwner":"o/shop","viewerPermission":"WRITE"}');
  write(at("trusted"), 'github = ["owner"]\n');
  const check = (args = [], { cwd = shop, path = `${at("bin")}:${process.env.PATH}` } = {}) => {
    const { status, stdout, stderr } = spawnSync(process.execPath, [TOOL, ...args], { cwd, encoding: "utf8", env: { HOME: dir, PATH: path } });
    const lines = stdout.split("\n").filter(Boolean).map((line) => /^(ok|note|fail) +([^:]+): (.*)$/.exec(line) ?? assert.fail(line));
    const said = (kind) => Object.fromEntries(lines.filter((l) => l[1] === kind).map(([, , about, text]) => [about, text]));
    return { status, stderr, ok: said("ok"), note: said("note"), fail: said("fail") };
  };
  const commit = (path, files) => {
    for (const [file, text] of Object.entries(files)) write(join(path, file), text);
    git(path, "add", ".");
    git(path, "commit", "-qm", "change");
    return git(path, "rev-parse", "HEAD");
  };
  return { dir, at, write, shop, api, check, commit };
};

test("a platform that is ready passes for an epic and a program, and each line says what a run will use", (t) => {
  const { api, check, shop } = ready(t);
  const epic = check(["--workflow", "epic"]);
  assert.deepEqual([epic.status, epic.stderr, epic.note, epic.fail], [0, "", {}, {}]);
  assert.match(epic.ok.settings, /^the defaults, without a file at ~\/\.config\/t3-workflows\/settings\.toml, coder \S+ on codex, reviewer \S+ on claudeAgent$/);
  assert.equal(epic.ok.repositories, "api in local copies");
  assert.equal(epic.ok["platform commit"], `${git(shop, "rev-parse", "HEAD")} in ${shop}`);
  assert.equal(epic.ok["platform CI"], "`make check` within 300 seconds, one test within 20");
  assert.equal(epic.ok["api CI"], "`true` within 90 seconds, one test within 20");
  assert.equal(epic.ok["api commit"], `${git(api, "rev-parse", "HEAD")} in ${api}`);
  assert.deepEqual([epic.ok["platform in T3"], epic.ok["api in T3"], epic.ok["api laws"]], ["registered", "registered", "connected to the platform"]);
  assert.match(epic.ok.laws, /accepts coder and utility/);
  assert.equal(epic.ok.GitHub, "o/shop, where gh may write");
  assert.deepEqual([epic.ok["platform author"], epic.ok["api push"]], ["t <t@example.org>", "its origin lets Git push"]);
  assert.match(epic.ok.programs, /git, t3, .*flock, timeout/);
  assert.equal(epic.ok["trusted users"], "owner, from engineering/trusted-users.toml");
  const program = check(["--workflow", "program", "--goal", "PRD.md"]);
  assert.deepEqual([program.status, program.note, program.fail], [0, {}, {}]);
  assert.deepEqual([program.ok.plan, program.ok.stand], ["the goal is PRD.md", "stack-up and stack-down"]);
});

test("a review loop asks nothing of GitHub, and its check reads the checkout it is run in", (t) => {
  const { api, at, check, commit } = ready(t);
  rmSync(at("bin/gh"));
  git(api, "worktree", "add", "-qb", "feature", at("feature"));
  for (const cwd of [api, at("feature")]) {
    const { status, ok, fail } = check([], { cwd });
    assert.deepEqual([status, fail], [0, {}]);
    assert.ok(ok["platform commit"].endsWith(` in ${cwd}`));
    assert.deepEqual(Object.keys(ok), ["settings", "programs", "platform commit", "platform CI", "platform author", "platform in T3", "laws"]);
  }
  // The branch of the worktree has another gate than the main checkout.
  commit(at("feature"), { "t3.json": '{"scripts":[]}' });
  assert.deepEqual([api, at("feature")].map((cwd) => Object.keys(check([], { cwd }).fail)), [[], ["platform CI"]]);
});

test("a project that lacks things fails with a line for each and how to get it", (t) => {
  const { api, at, check, commit, shop, write } = ready(t);
  commit(api, { "t3.json": '{"scripts":[]}' });
  write(at("registered"), `${shop}\n`);
  write(at("repository"), '{"nameWithOwner":"o/shop","viewerPermission":"READ"}');
  write(at("trusted"), 'GitHub = ["owner"]');
  rmSync(`${api}.git`, { recursive: true });
  write(at("plugin/hooks/session/start.py"), "import sys\nsys.exit('unknown preset')\n");
  write(at(".config/t3-workflows/settings.toml"), 'language = "German"\n');
  const { status, fail, ok, note } = check(["--workflow", "epic"]);
  assert.equal(status, 1);
  assert.deepEqual(Object.keys(fail), ["settings", "api CI", "api in T3", "api laws", "laws"]);
  assert.match(fail.settings, /language belongs to owner: write it as owner\.language/);
  assert.match(fail["api CI"], /api\/t3\.json has no script named ci/);
  assert.ok(fail["api in T3"].endsWith(`register the project with: t3 project add '${api}'`));
  assert.match(fail.laws, /refuses a session with the preset coder.*unknown preset/);
  // An epic without an issue reaches no GitHub.
  assert.match(note.GitHub, /gh may not write to o\/shop.*one without does not/);
  assert.match(note["api push"], /Git cannot push from .*api to its origin: fatal: .*api\.git.*one without does not/);
  assert.match(note["trusted users"], /unknown key GitHub/);
  assert.match(check(["--workflow", "program"]).fail.GitHub, /gh may not write to o\/shop$/);
  assert.ok(ok["platform CI"]);
});

test("a member without a local copy, a base a repository lacks and a tool that is not installed are named", (t) => {
  const { api, at, check, shop } = ready(t);
  git(shop, "branch", "stable");
  assert.match(check(["--workflow", "epic", "--base", "stable"]).fail["api commit"], /the base "stable" names no commit in .*\/api$/);
  rmSync(api, { recursive: true });
  assert.match(check(["--workflow", "epic"]).fail.repositories, /Clone o\/api there/);
  mkdirSync(at("only-git"));
  for (const name of ["git", "sh"]) symlinkSync(execFileSync("sh", ["-c", `command -v ${name}`], { encoding: "utf8" }).trim(), at("only-git", name));
  const { status, fail, note } = check(["--workflow", "program"], { path: at("only-git") });
  assert.equal(status, 1);
  assert.match(fail.programs, /^t3 is not on the PATH of the T3 server\. The versions that work: /);
  assert.match(fail["platform in T3"], /^t3 is not on PATH/);
  assert.match(fail.GitHub, /^gh is not on PATH/);
  assert.match(note.laws, /not installed here/);
});

test("what works with an effect is a note, and the run can start", (t) => {
  const { api, at, check, commit, shop, write } = ready(t);
  git(shop, "rm", "-qr", "engineering/docs");
  commit(shop, { "t3.json": GATE });
  commit(api, { ".engineering-principles.toml": "" });
  git(api, "config", "status.showUntrackedFiles", "no");
  write(join(api, "draft"), "not committed");
  write(at("plugins"), "[]");
  write(at("repository"), '{"nameWithOwner":"upstream/shop","viewerPermission":"ADMIN"}');
  rmSync(at("trusted"));
  const { status, note, fail } = check(["--workflow", "program"]);
  assert.deepEqual([status, fail], [0, {}]);
  assert.deepEqual(Object.keys(note), ["repositories", "api", "laws", "stand", "GitHub", "trusted users"]);
  assert.match(note.repositories, /engineering\/docs\/platform\/ holds no page/);
  assert.match(note.api, /do not get the shared laws/);
  assert.match(note.laws, /not installed here: sessions get no laws/);
  assert.match(note.stand, /no stack-up/);
  assert.match(note.GitHub, /pushes to o\/shop, its origin, and opens pull requests in upstream\/shop/);
  assert.match(note["trusted users"], /nobody can give a \/t3 command/);
  write(at(".config/engineering-principles/trusted-users.toml"), 'github = ["friend"]');
  assert.equal(check(["--workflow", "program"]).ok["trusted users"], "friend, from your own list");
  assert.match(check([], { cwd: api }).note.platform, /1 uncommitted paths stay out of the run\. A loop in this checkout refuses to start/);
});

test("the goal of a program is a committed file with text inside the repository, and not its plan", (t) => {
  const { check, commit, shop, write } = ready(t);
  const plan = (goal) => {
    const { status, ok, fail } = check(["--workflow", "program", "--goal", goal]);
    assert.equal(status, fail.plan ? 1 : 0);
    return ok.plan ?? fail.plan;
  };
  commit(shop, { "blank.md": " \n", "docs/goal.md": "Sell", "ROADMAP.md": "# Plan\n" });
  symlinkSync("PRD.md", join(shop, "alias.md"));
  commit(shop, {});
  write(join(shop, "draft.md"), "Not committed");
  assert.equal(plan(join(shop, "docs/goal.md")), "the goal is docs/goal.md");
  for (const [goal, message] of [
    ["draft.md", /no file with text.*Commit the goal first/], ["blank.md", /no file with text/], ["alias.md", /regular file/],
    ["../api/t3.json", /inside the repository/], ["ROADMAP.md", /needs a file of its own/],
  ]) assert.match(plan(goal), message);
  assert.equal(check(["--workflow", "program"]).ok.plan, "the goal is a text");
});

test("arguments that make no sense end with 2 and check nothing", (t) => {
  const { check } = ready(t);
  for (const [args, message] of [
    [["--workflow", "deploy"], /review-loop, epic, program/], [["--goal", "PRD.md"], /--goal belongs to --workflow program/],
    [["--workflow", "epic", "--goal", "PRD.md"], /--goal belongs/], [["--worktree", "x"], /--worktree/], [["epic"], /epic/],
  ]) {
    const { status, stderr, ok, fail } = check(args);
    assert.deepEqual([status, ok, fail], [2, {}, {}]);
    assert.match(stderr, message);
  }
});

test("outside a checkout the tool says where to run it", (t) => {
  const { check, dir } = ready(t);
  const { status, stderr } = check([], { cwd: dir });
  assert.equal(status, 1);
  assert.match(stderr, /Run this in a Git checkout of the project/);
});
