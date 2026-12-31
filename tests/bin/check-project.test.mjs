// The check before a run (bin/check-project.mjs), whole, as its user runs it in a project: with a home of its own.
// Small scripts that refuse everything but a read play `t3`, `gh`, the clients and the plugin of Engineering Principles.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { catalogs } from "../support/catalogs.mjs";
import { requestOf } from "../support/records.mjs";
import { GATE, MISE, mapOf, sandbox, useMise } from "../support/repos.mjs";
import { git, principlesHooks, readOnlyHook } from "../support/runtime.mjs";

const { recordsKey } = await import("../../src/github/proven.mjs");
const { withRequest } = await import("../../src/github/said.mjs");
const { basePair } = await import("../../src/program/bases.mjs");
const TOOL = join(import.meta.dirname, "../../bin/check-project.mjs");
const CONNECTED = 'platform = "o/shop"\nplatformPath = "../shop"\n';
const STAND = '"stand:up" = "up"\n"stand:down" = "down"\n' + GATE;
const CI = "`MISE_OVERRIDE_CONFIG_FILENAMES=mise.toml mise run --continue-on-error check`";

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
  const shop = repo("shop", { files: { "tasks.toml": STAND, "engineering/platform.toml": mapOf("api"), "engineering/docs/platform/overview.md": "The shop calls the API.", "PRD.md": "# Shop\n" }, origin: true });
  const api = repo("api", { files: { "tasks.toml": GATE, ".engineering-principles.toml": CONNECTED, "mise.toml": MISE + '[env]\nCI_BUDGET_SECONDS = "90"\n' }, origin: true });
  write(at("bin/t3"), `#!/bin/sh
test "$*" = "thread show --help" && echo --messages --json && exit
test "$*" = "workflow store list program/p/ --json" && exec cat '${at("store")}'
test "$1 $2 $3 $5" = "workflow store list --json" && case "$4" in records/*) exec cat '${at("records")}';; program/q/|issue-beginnings/*) echo '[]'; exit;; esac
case "$*" in "workflow list --status "*" --tag program-"*" --json") exec cat '${at("runs")}';; "workflow show other --json") exec cat '${at("run")}';; esac
test "$1 $2 $3 $5" = "thread list --project --json" && grep -qxF "$4" '${at("registered")}' && echo '[]' && exit
echo "No project at $4" >&2; exit 1\n`, 0o755);
  // \`gh\` works with the repository of the origin, whichever it would choose itself.
  write(at("bin/gh"), `#!/bin/sh
case "$*" in
  "issue view --help") echo "blockedBy, parent, subIssues"; exit;;
esac
test -e '${at("fault")}' && rm '${at("fault")}' && { echo "HTTP 502: Bad Gateway" >&2; exit 1; }
test "$GH_REPO" = o/shop || { echo "gh was left to choose a repository" >&2; exit 1; }
case "$*" in
  "repo view o/shop --json nameWithOwner,viewerPermission") test -e '${at("repository")}' && exec cat '${at("repository")}'
    echo "HTTP 401: Bad credentials $GH_TOKEN" >&2; exit 1;;
  "api graphql --paginate --slurp "*"url=https://github.com/o/shop/issues/1") cat '${at("comments")}';;
  "api graphql --paginate --slurp "*"issues(first: 100, "*"-F owner={owner} -F name={repo}") cat '${at("issues")}';;
  "api graphql -f query="*"url=https://github.com/o/shop/issues/1" | "api graphql -f query="*"url=https://github.com/o/Shop/issues/1")
    echo '{"data":{"resource":{"url":"https://github.com/o/shop/issues/1","state":"'$(cat '${at("state")}')'"}}}';;
  "api -H "*" repos/{owner}/{repo}/contents/engineering/trusted-users.toml")
    test -e '${at("trusted")}' && exec cat '${at("trusted")}'
    echo '{"message":"Not Found"}'; echo "gh: Not Found (HTTP 404)" >&2; exit 1;;
  *) echo "unexpected gh $*" >&2; exit 1;;
esac\n`, 0o755);
  // The app server of Codex answers while its input is open.
  for (const client of ["claude", "codex"]) write(at("bin", client), `#!/bin/sh
case "$*" in "plugin list --json${client === "codex" ? " --disable remote_plugin" : ""}") exec cat '${at(client)}';; esac
test "$0 $*" = '${at("bin/codex")} app-server' && while read -r line; do case "$line" in *hooks/list*) cat '${at("hooks")}'; echo;; esac; done\n`, 0o755);
  const reviews = (...hooks) => write(at("hooks"), JSON.stringify({ id: 2, result: { data: [{ hooks: [...principlesHooks, ...hooks] }] } }));
  reviews(readOnlyHook);
  write(at("claude"), JSON.stringify([{ id: "engineering-principles@o", enabled: true, installPath: at("plugin") }]));
  write(at("codex"), JSON.stringify({ installed: [{ pluginId: "engineering-principles@o", enabled: true, source: { path: at("plugin") } }] }));
  for (const [instance, said] of Object.entries(catalogs)) write(at(`.t3/caches/${instance}.json`), JSON.stringify(said));
  // The plugin notes what it is asked, with the member's own file as the asked folder has it.
  write(at("plugin/hooks/session/start.py"), `import pathlib, sys
notes = pathlib.Path(sys.argv[2], "mise.toml")
print(sys.argv[4], notes.read_text().strip() if notes.exists() else "", file=open('${at("asked")}', "a"))
print(*(pathlib.Path(sys.argv[6]).read_text().split("\\n")[1:-1] if len(sys.argv) > 6 else ["none"]), sep=", ", file=open('${at("revisions")}', "a"))
print('{"interfaceVersion": 1, "split": []}')\n`);
  // The origin has an address on GitHub for a program.
  write(at("bin/git"), `#!/bin/sh\ntest "$PWD $*" = "${shop} remote get-url origin" && echo https://github.com/o/shop.git && exit\nexec ${execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim()} "$@"\n`, 0o755);
  write(at("state"), "OPEN");
  write(at("store"), "[]");
  write(at("runs"), "[]");
  write(at("records"), "[]");
  write(at("registered"), `${shop}\n${api}\n`);
  write(at("repository"), '{"nameWithOwner":"o/shop","viewerPermission":"WRITE"}');
  write(at("trusted"), 'github = ["owner"]\n');
  const check = (args = [], { cwd = shop, path = `${at("bin")}:${process.env.PATH}` } = {}) => {
    const { status, stdout, stderr } = spawnSync(TOOL, args, { cwd, encoding: "utf8", env: { HOME: dir, PATH: path, GH_TOKEN: "gho_synthetic" } });
    assert.doesNotMatch(stdout + stderr, /synthetic/);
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
  const refs = () => [shop, api].map((path) => git(path, "show-ref", "--head") + git(path, "worktree", "list"));
  return { dir, at, write, shop, api, check, commit, refs, reviews };
};

test("a platform that is ready passes for an epic and a program, and each line says what a run will use", (t) => {
  const { api, check, shop } = ready(t);
  const epic = check(["--workflow", "epic"]);
  assert.deepEqual([epic.status, epic.stderr, epic.note, epic.fail], [0, "", {}, {}]);
  assert.match(epic.ok.settings, /^the defaults, without a file at ~\/\.config\/t3-workflows\/settings\.toml, coder \S+ on codex, reviewer \S+ on claudeAgent$/);
  assert.equal(epic.ok.repositories, "api in local copies");
  assert.equal(epic.ok.overview, "engineering/docs/platform/");
  assert.equal(epic.ok["platform commit"], `${git(shop, "rev-parse", "HEAD")} in ${shop}`);
  assert.equal(epic.ok["platform CI"], CI + " within 300 seconds, one test within 20");
  assert.equal(epic.ok["api CI"], CI + " within 90 seconds, one test within 20");
  assert.equal(epic.ok["api commit"], `${git(api, "rev-parse", "HEAD")} in ${api}`);
  assert.deepEqual([epic.ok["platform in T3"], epic.ok["api in T3"]], ["registered", "registered"]);
  for (const name of ["platform", "api"]) assert.match(epic.ok[`${name} laws`], /accepts coder and utility/);
  assert.equal(epic.ok.GitHub, "o/shop, where gh may write");
  assert.equal(epic.ok["platform author"], "t <t@example.org>");
  assert.match(epic.ok["api push"], /^a dry run reaches its origin with your credentials and passes the local hooks\. Branch protection and hooks on the server show only at a real push$/);
  assert.match(epic.ok.programs, /git, t3, .*flock, timeout/);
  assert.equal(epic.ok["trusted users"], "owner, from engineering/trusted-users.toml");
  const program = check(["--workflow", "program", "--goal", "PRD.md"]);
  assert.deepEqual([program.status, program.note, program.fail], [0, {}, {}]);
  assert.deepEqual([program.ok.plan, program.ok.stand], ["the goal is PRD.md", "stand:up and stand:down"]);
});

test("a fault of GitHub that passes fails no project", (t) => {
  const { at, check, write } = ready(t);
  write(at("fault"), "");
  const { status, ok } = check(["--workflow", "program", "--goal", "PRD.md"]);
  assert.deepEqual([status, ok.GitHub, existsSync(at("fault"))], [0, "o/shop, where gh may write", false]);
});

test("the plugin gets the commits of the other repositories, as in a run, and none for a review loop or a repository without the shared laws", (t) => {
  const { api, at, check, commit, shop } = ready(t);
  const asked = (...args) => {
    rmSync(at("revisions"), { force: true });
    assert.deepEqual(check(...args).fail, {});
    return [...new Set(readFileSync(at("revisions"), "utf8").trim().split("\n"))].sort();
  };
  const [ofShop, ofApi] = [shop, api].map((path) => git(path, "rev-parse", "HEAD"));
  for (const args of [["--workflow", "epic"], ["--workflow", "program", "--goal", "PRD.md"]]) assert.deepEqual(asked(args), [`api = "${ofApi}"`, `platform = "${ofShop}"`]);
  assert.deepEqual(asked([], { cwd: api }), ["none"]);
  const without = commit(api, { ".engineering-principles.toml": "" });
  assert.deepEqual(asked(["--workflow", "epic"]), [`api = "${without}"`, "none"]);
});

test("a program without an origin on GitHub can't report, and a setting that Git ignores counts for no repository of it", (t) => {
  const { api, at, check, write } = ready(t);
  write(join(api, ".git/info/exclude"), "mise.toml.local\n.engineering-principles.local\n");
  for (const file of ["mise.toml.local", ".engineering-principles.local"]) write(join(api, file), "typo = 1\n");
  write(at("plugin/hooks/session/start.py"), `import pathlib, sys
if pathlib.Path(sys.argv[2], ".engineering-principles.local").exists(): sys.exit("unknown settings")
print('{"interfaceVersion": 1, "split": []}')\n`);
  const program = ["--workflow", "program", "--goal", "PRD.md"];
  assert.deepEqual(check(program).fail, {});
  rmSync(at("bin/git"));
  assert.match(check(program).fail.GitHub, /^A program reports to an issue on GitHub, and \S+shop has no GitHub origin/);
});

test("a review loop asks nothing of GitHub, and its check reads the checkout it is run in", (t) => {
  const { api, at, check, commit } = ready(t);
  rmSync(at("bin/gh"));
  git(api, "worktree", "add", "-qb", "feature", at("feature"));
  for (const cwd of [api, at("feature")]) {
    const { status, ok, fail } = check([], { cwd });
    assert.deepEqual([status, fail], [0, {}]);
    assert.ok(ok["platform commit"].endsWith(` in ${cwd}`));
    assert.deepEqual(Object.keys(ok), ["settings", "programs", "platform commit", "platform checkout", "platform CI", "platform author", "platform in T3", "platform laws", "reviewers"]);
    assert.equal(ok["platform checkout"], `clean, on ${cwd === api ? "main" : "feature"}`);
  }
  // The branch of the worktree has another gate than the main checkout.
  commit(at("feature"), { "tasks.toml": "" });
  assert.deepEqual([api, at("feature")].map((cwd) => Object.keys(check([], { cwd }).fail)), [[], ["platform CI"]]);
});

test("a review loop needs the committed CI command in its checkout, also behind a link and with the ends of lines that Git writes there", (t) => {
  const { api, check, commit, write } = ready(t);
  rmSync(join(api, "tasks.toml"));
  symlinkSync("./config.toml", join(api, "tasks.toml"));
  commit(api, { "config.toml": `${GATE}\n`, ".gitattributes": "config.toml text eol=crlf\n" });
  rmSync(join(api, "config.toml"));
  git(api, "restore", "config.toml");
  assert.match(readFileSync(join(api, "config.toml"), "utf8"), /\r\n$/);
  assert.deepEqual(check([], { cwd: api }).fail, {});
  git(api, "update-index", "--assume-unchanged", "config.toml");
  write(join(api, "config.toml"), 'check = "another"');
  assert.equal(git(api, "status", "--porcelain"), "");
  const { status, fail } = check([], { cwd: api });
  assert.deepEqual([status, Object.keys(fail)], [1, ["platform CI"]]);
  assert.match(fail["platform CI"], /Working files differ from \w+: \S+tasks\.toml/);
  // An epic works in new worktrees.
  assert.deepEqual(check(["--workflow", "epic"]).fail, {});
});

test("a checkout that no review loop can work in fails, and for an epic its uncommitted files are a note", (t) => {
  const { api, check, commit, write } = ready(t);
  const refused = (message, args = []) => {
    const { status, fail } = check(args, { cwd: api });
    assert.deepEqual([status, Object.keys(fail)], [1, ["platform checkout"]]);
    assert.match(fail["platform checkout"], message);
  };
  write(join(api, "draft"), "not committed");
  refused(/api has 1 uncommitted paths: commit or stash them first$/);
  const epic = check(["--workflow", "epic"]);
  assert.deepEqual([epic.status, epic.fail, epic.note], [0, {}, { api: "1 uncommitted paths stay out of the run" }]);
  git(api, "stash", "-qu");
  git(api, "switch", "-q", "--detach");
  refused(/api has a detached HEAD: check out the working branch first$/);
  git(api, "switch", "-qc", "other");
  commit(api, { "other.txt": "" });
  git(api, "switch", "-q", "main");
  refused(/HEAD \w+ in .*api does not descend from \w+$/, ["--base", "other"]);
  assert.equal(check(["--base", "main"], { cwd: api }).status, 0);
});

test("a misspelled map fails instead of leaving one repository, for an epic and a program", (t) => {
  const { check, commit, shop } = ready(t);
  commit(shop, { "engineering/platform.toml": mapOf("api").replace("[repositories]", "[repositores]") });
  for (const workflow of ["epic", "program"]) {
    const { status, fail, ok } = check(["--workflow", workflow]);
    assert.deepEqual([status, Object.keys(fail), ok.repositories], [1, ["repositories"], undefined]);
    assert.match(fail.repositories, /engineering\/platform\.toml: unknown key repositores/);
  }
});

test("a project that lacks things fails with a line for each and how to get it", (t) => {
  const { api, at, check, commit, shop, write } = ready(t);
  commit(api, { "tasks.toml": "" });
  write(at("registered"), `${shop}\n`);
  write(at("repository"), '{"nameWithOwner":"o/shop","viewerPermission":"READ"}');
  write(at("trusted"), 'GitHub = ["owner"]');
  rmSync(`${api}.git`, { recursive: true });
  write(at("plugin/hooks/session/start.py"), "import sys\nsys.exit('unknown preset')\n");
  const { status, fail, ok, note } = check(["--workflow", "epic"]);
  assert.equal(status, 1);
  assert.deepEqual(Object.keys(fail), ["platform laws", "api CI", "api in T3", "api laws"]);
  assert.match(fail["api CI"], /api has no mise check task/);
  assert.ok(fail["api in T3"].endsWith(`register the project with: t3 project add '${api}'`));
  assert.match(fail["api laws"], /On the instance claudeAgent, Engineering Principles refuses a session with the preset coder in .*api at \w+: unknown preset/);
  // An epic without an issue reaches no GitHub.
  assert.match(note.GitHub, /gh may not write to o\/shop.*one without does not/);
  assert.match(note["api push"], /Git cannot push from .*api to its origin: fatal: .*api\.git.*one without does not/);
  assert.match(note["trusted users"], /unknown key GitHub/);
  assert.match(check(["--workflow", "program"]).fail.GitHub, /gh may not write to o\/shop$/);
  rmSync(at("repository"));
  assert.match(check(["--workflow", "program"]).fail.GitHub, /HTTP 401: Bad credentials \[secret\]$/);
  assert.ok(ok["platform CI"]);
  write(at(".config/t3-workflows/settings.toml"), 'language = "German"\n');
  const wrong = check();
  assert.deepEqual([wrong.status, Object.keys(wrong.fail)], [1, ["settings"]]);
  assert.match(wrong.fail.settings, /language belongs to owner: write it as owner\.language/);
  assert.match(wrong.note.laws, /not checked, and neither are the reviewers, since the settings do not say which clients/);
});

test("a pre-push hook that refuses and a key that cannot seal stop a program, and are a note for an epic without an issue", (t) => {
  const { api, at, check, write } = ready(t);
  write(join(api, ".git/hooks/pre-push"), '#!/bin/sh\necho "No push on Fridays" >&2\nexit 1\n', 0o755);
  write(at(".config/t3-workflows/settings.toml"), '[commands]\nidentity = "gone"\n');
  const epic = check(["--workflow", "epic"]);
  assert.deepEqual([epic.status, epic.fail], [0, {}]);
  assert.match(epic.note["api push"], /pre-push hook of .*api refuses a push to its origin: No push on Fridays\. An epic with an issue needs this/);
  assert.match(epic.note["programs for an issue"], /ssh-keygen \S+ cannot read .*gone, the key of commands\.identity/);
  const program = check(["--workflow", "program"]);
  assert.deepEqual([program.status, Object.keys(program.fail)], [1, ["programs", "api push"]]);
  // A review loop pushes nothing and seals nothing.
  assert.equal(check([], { cwd: api }).status, 0);
});

test("the laws and limits are those of the commit a run starts from, and a passing copy of it is gone afterwards", (t) => {
  const { api, at, check, commit, refs, shop } = ready(t);
  for (const path of [shop, api]) git(path, "branch", "stable");
  commit(api, { "mise.toml": MISE + '[env]\nCI_BUDGET_SECONDS = "45"\n' });
  const before = refs();
  const { ok, status } = check(["--workflow", "epic", "--base", "stable"]);
  assert.equal(status, 0);
  assert.match(ok["api CI"], /within 90 seconds/);
  assert.match(readFileSync(at("asked"), "utf8"), /^utility \[task_config\]\nincludes = \["tasks\.toml"\]\n\[env\]\nCI_BUDGET_SECONDS = "90"$/m);
  assert.doesNotMatch(readFileSync(at("asked"), "utf8"), /"45"/);
  assert.deepEqual(refs(), before);
});

test("a program that goes on is checked at the commits its branches and records lead to, wherever the checkouts stand", (t) => {
  const { api, at, check, commit, refs, shop, write } = ready(t);
  const issue = "https://github.com/o/shop/issues/1";
  const started = { platform: git(shop, "rev-parse", "HEAD"), api: git(api, "rev-parse", "HEAD") };
  const mark = ["platform", "api"].map((name) => basePair(name, { head: started[name], path: name === "api" ? "../api" : "." })).join(" ");
  const record = `Starting commits\n\n<!-- t3 program p bases ${mark} -->`;
  const comments = [["wrong", false], [null, true], ["copied", true]].map(([sha, viewerDidAuthor], i) => ({ url: `${issue}#issuecomment-${i + 1}`,
    body: sha ? `<!-- t3 program p bases platform=${sha} -->` : record, viewerDidAuthor, lastEditedAt: null }));
  write(at("comments"), JSON.stringify([{ data: { resource: { comments: { nodes: comments } } } }]));
  const said = withRequest([], ...requestOf(record, comments[1].url));
  write(at("records"), JSON.stringify([{ key: recordsKey(issue), value: { said } }]));
  // Another clone finished a milestone: it dropped the stand and the reached goal. This one knows the branch at its start.
  git(shop, "branch", "program/p");
  git(at(), "clone", "-qb", "program/p", shop, at("elsewhere"));
  git(at("elsewhere"), "rm", "-q", "PRD.md");
  const newest = commit(at("elsewhere"), { "tasks.toml": GATE });
  git(at("elsewhere"), "push", "-q", `${shop}.git`, "program/p");
  commit(api, { "tasks.toml": "" });
  const before = refs();
  const args = ["--workflow", "program", "--program", "p", "--goal", "PRD.md"];
  const { status, ok, note, fail } = check([...args, "--issue", issue.replace("shop", "Shop")]);
  assert.deepEqual([status, fail], [0, {}]);
  assert.equal(ok.program, `${issue} goes on, and an epic builds each milestone`);
  assert.equal(ok["platform commit"], `${newest} in ${shop}: program/p on origin, which is ahead of this clone`);
  assert.equal(ok["api commit"], `${started.api} in ${api}: the recorded start, without a branch program/p yet`);
  for (const name of ["platform", "api"]) assert.ok(ok[`${name} CI`].startsWith(CI));
  assert.match(ok.plan, /PRD\.md is gone at/);
  assert.match(check([...args.slice(0, -1), "./PRD.md", "--issue", issue]).ok.plan, /PRD\.md is gone at/);
  assert.match(note.stand, /no stand:up/);
  assert.equal(note.program, undefined);
  assert.deepEqual(refs(), before);
  // A T3 that can prove no record refuses to go on, as the run would.
  write(at("records"), "[]");
  assert.match(check([...args, "--issue", issue]).fail.program, /^This T3 server wrote no record of program\/p on .* Name the SSH key that signed them/);
  write(at("records"), JSON.stringify([{ key: recordsKey(issue), value: { said } }]));
  // Without the address the program is unknown here, and nothing else is claimed of it.
  const unknown = check(args);
  assert.equal(unknown.status, 1);
  assert.deepEqual(Object.keys(unknown.ok).filter((line) => /commit|CI|plan/.test(line)), []);
  write(at("store"), JSON.stringify([{ key: "program/p/issue", value: { url: issue } }]));
  assert.equal(check(args).ok["platform commit"], ok["platform commit"]);
  write(at("state"), "CLOSED");
  const closed = check(args);
  assert.deepEqual([closed.status, closed.fail.program], [1, `Somebody closed ${issue}, which ends the program. Open it again`]);
  write(at("state"), "OPEN");
  // Without a branch and an issue of its own a run would begin the program there and open one.
  write(at("issues"), JSON.stringify([{ data: { repository: { issues: { nodes: [] } } } }]));
  const fresh = check(["--workflow", "program", "--program", "q"]);
  assert.equal(fresh.ok.program, "program/q goes on, and an epic builds each milestone");
  assert.match(fresh.note.program, /^no issue names it as its own, so a run opens one\. If it has an issue, give the address with --issue$/);
});

test("an author that a person gave to the main checkout alone is none for the worktree of a run", (t) => {
  const { at, check, shop, write } = ready(t);
  write(at("own"), "[user]\n\tname = t\n\temail = t@example.org\n");
  write(at(".gitconfig"), `[user]\n\tuseConfigOnly = true\n[includeIf "gitdir:${shop}/.git"]\n\tpath = ${at("own")}\n`);
  const { status, fail } = check(["--workflow", "program", "--goal", "PRD.md"]);
  assert.equal(status, 1);
  assert.match(fail["platform author"], /Git has no author for commits in \S+shop at \w+/);
  assert.equal(check([]).fail["platform author"], undefined); // a loop works in the checkout itself
  for (const [branch, passes] of [["**", true], ["main", false]]) {
    write(at(".gitconfig"), `[user]\n\tuseConfigOnly = true\n[includeIf "onbranch:${branch}"]\n\tpath = ${at("own")}\n`);
    assert.equal(check(["--workflow", "program", "--goal", "PRD.md"]).fail["platform author"] === undefined, passes, branch);
  }
});

test("a member without a local copy, a base a repository lacks and a tool that is not installed are named", (t) => {
  const { api, at, check, shop } = ready(t);
  git(shop, "branch", "stable");
  assert.match(check(["--workflow", "epic", "--base", "stable"]).fail["api commit"], /the base "stable" names no commit in .*\/api$/);
  rmSync(api, { recursive: true });
  assert.match(check(["--workflow", "epic"]).fail.repositories, /Clone o\/api there/);
  mkdirSync(at("only-git"));
  rmSync(at("claude"));
  symlinkSync(at("bin/git"), at("only-git/git"));
  for (const name of ["sh", "flock"]) symlinkSync(execFileSync("sh", ["-c", `command -v ${name}`], { encoding: "utf8" }).trim(), at("only-git", name));
  symlinkSync(process.execPath, at("only-git/bun"));
  const { status, fail, note } = check(["--workflow", "program"], { path: at("only-git") });
  assert.equal(status, 1);
  assert.match(fail.programs, /^t3 is not on the PATH of the T3 server\. Tested with t3 \S+: .* gh is not on the PATH/);
  assert.match(fail["platform in T3"], /^t3 is not on PATH/);
  assert.match(fail.GitHub, /^gh is not on PATH/);
  assert.match(note["platform laws"], /not installed here/);
});

test("what works with an effect is a note, and the run can start", (t) => {
  const { api, at, check, commit, shop, write } = ready(t);
  git(shop, "rm", "-qr", "engineering/docs");
  commit(shop, { "tasks.toml": GATE });
  commit(api, { ".engineering-principles.toml": "" });
  write(at("codex"), '{"installed":[]}');
  rmSync(at("trusted"));
  const { status, note, fail } = check(["--workflow", "program"]);
  assert.deepEqual([status, fail], [0, {}]);
  assert.deepEqual(Object.keys(note), ["overview", "platform laws", "api laws", "api", "stand", "trusted users"]);
  assert.match(note.overview, /engineering\/docs\/platform\/ holds no page/);
  assert.match(note.api, /do not get the shared laws/);
  assert.match(note["api laws"], /not in the profile of codex: its sessions get no laws/);
  assert.match(note.stand, /no stand:up/);
  assert.match(note["trusted users"], /nobody can give a \/t3 command/);
  write(at(".config/engineering-principles/trusted-users.toml"), 'github = ["friend"]');
  assert.equal(check(["--workflow", "program"]).ok["trusted users"], "friend, from your own list");
  write(at("claude"), "[]");
  assert.match(check([], { cwd: api }).note["platform laws"], /not installed here: sessions get no laws/);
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
    ["../api/tasks.toml", /inside the repository/], ["ROADMAP.md", /needs a file of its own/],
  ]) assert.match(plan(goal), message);
  assert.equal(check(["--workflow", "program"]).ok.plan, "the goal is a text");
});

test("arguments that make no sense end with 2 and check nothing", (t) => {
  const { check } = ready(t);
  for (const [args, message] of [
    [["--workflow", "deploy"], /review-loop, epic, program/], [["--goal", "PRD.md"], /--goal belongs to --workflow program/],
    [["--workflow", "epic", "--goal", "PRD.md"], /--goal belongs/], [["--program", "p"], /--program belongs to --workflow program/],
    [["--workflow", "program", "--issue", "x"], /--issue belongs to --program/], [["--workflow", "program", "--program", "../p"], /id of a program/], [["--worktree", "x"], /--worktree/], [["epic"], /epic/],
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

test("a Codex that could write in a review fails the check of a workflow that lets it review, and of no other", (t) => {
  const { check, reviews } = ready(t);
  reviews({ ...readOnlyHook, trustStatus: "untrusted" });
  const epic = check(["--workflow", "epic"]);
  assert.equal(epic.status, 1);
  assert.match(epic.fail.reviewers, /its hook read-only\.mjs is not trusted.*Set the hook up as in .*clients\.md#let-codex-review/);
  const loop = check();
  assert.deepEqual([loop.status, loop.ok.reviewers], [0, "reviews on claudeAgent can only read"]);
});

test("what GitHub and the plugin answer is told without a credential of the environment", (t) => {
  const { at, write, dir, shop } = ready(t);
  const env = { HOME: dir, PATH: at("bin") + ":" + process.env.PATH, GH_TOKEN: "synthetic-gh", NPM_TOKEN: "synthetic-plugin" };
  write(at("repository"), JSON.stringify({nameWithOwner:"o/" + env.GH_TOKEN, viewerPermission:"WRITE"}));
  write(at("plugin/hooks/session/start.py"), 'import os,json\nprint(json.dumps(dict(interfaceVersion=1,split=[dict(name=os.environ["NPM_TOKEN"])])))\n');
  const {stdout, status} = spawnSync(TOOL, ["--workflow", "program"], {cwd:shop, env, encoding:"utf8"});
  assert.equal(status,0);
  assert.deepEqual([stdout.includes(env.GH_TOKEN),stdout.includes(env.NPM_TOKEN)], [false,false]);
});

test("the project check reads the mise tasks at the requested base without executing them", (t) => {
  const { shop, api, check, commit, at } = ready(t);
  const gate = '[check]\nrun = \'touch "$HOME/ran"\'\n';
  useMise(api, gate);
  useMise(shop, gate + '["stand:up"]\nrun = "false"\n["stand:down"]\nrun = "false"\n', "[env]\nCI_BUDGET_SECONDS = 70\n");
  const args = ["--workflow", "program", "--goal", "PRD.md"];
  for (const options of [[], args, ["--workflow", "epic"]]) {
    const { status, fail, ok } = check(options);
    assert.equal(status, 0, JSON.stringify(fail));
    assert.match(ok["platform CI"], /mise run .*check` within 70/);
    if (options === args) assert.match(ok.stand, /stand:up.*stand:down/);
  }
  for (const path of [shop, api]) git(path, "branch", "ready");
  commit(shop, { "tasks.toml": '[test]\nrun = "true"' });
  assert.match(check(args).fail["platform CI"], /check/);
  assert.equal(check([...args, "--base", "ready"]).status, 0);
  assert.equal(existsSync(at("ran")), false);
});
