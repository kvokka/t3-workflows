// The bootstrap and launch checks follow the same program as setup and recovery,
// without creating program branches or borrowing a moving HEAD for an old member.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { git } from "../support/runtime.mjs";
import { GATE, sandbox } from "../support/repos.mjs";
import { configOf } from "../../workflows/src/runs/worktrees.mjs";
import { basePair } from "../../workflows/src/program/bases.mjs";
import { setupOf } from "../../workflows/src/program/places.mjs";
import { resumeOf } from "../../workflows/src/program/resume.mjs";

const { dir, repo, cleanup } = sandbox("project-program");
after(cleanup);
process.env.PATH = dir + ":" + process.env.PATH;
const root = join(dir, "o/root"), worker = join(dir, "o/worker");
const cli = fileURLToPath(new URL("../../workflows/bin/check-project.mjs", import.meta.url));
const list = [root, worker].map((workspaceRoot) => ({ workspaceRoot }));
const check = (args, input = list, cwd = root) => spawnSync(process.execPath, [cli, ...args], {
  cwd, env: { ...process.env, T3CODE_HOME: "server", EXPECTED_HOME: join(cwd, "server") },
  input: JSON.stringify(input), encoding: "utf8",
});
const starts = (result, heads) => {
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual([...result.stdout.matchAll(/starts at (\w+)/g)].map((m) => m[1]), [heads.root, heads.worker]);
};
const commit = (path, message) => {
  git(path, "add", ".");
  git(path, "commit", "--allow-empty", "-qm", message);
  return git(path, "rev-parse", "HEAD");
};
const branch = "program/p";
const issue = "https://github.com/o/root/issues/1";
const mark = (pairs) => ({ body: `<!-- t3 program p bases ${pairs} -->`, viewerDidAuthor: true });
// The comments on the program's issue: its starting records after `others`, a page each for the CLI, one read for a run.
const ledger = (records, ...others) => {
  const nodes = [...others, ...Object.entries(records).map(([name, record]) => mark(basePair(name, record)))];
  const resource = (comments) => ({ data: { resource: { subIssues: { nodes: [] }, comments } } });
  writeFileSync(join(dir, "pages"), JSON.stringify(nodes.map((node) => resource({ nodes: [node] }))));
  writeFileSync(join(dir, "comments"), JSON.stringify(resource({ nodes, pageInfo: { hasNextPage: false } })));
};
const system = ["--system", "root,worker"];
const launch = ["--launch", "program", "--t3", ...system];
const program = ["--program", "p", "--issue", issue];
const resume = (base) => resumeOf("p", branch, root, base, issue, [], "run").run();
T3.runs = () => Effect.succeed([]);

writeFileSync(join(dir, "t3"), `#!/bin/sh
test "$PWD/$T3CODE_HOME" = "$EXPECTED_HOME" || exit 1
test "$*" = "workflow store list ${branch}/name --json" || exit 1
cat "$HOME/name"`, { mode: 0o755 });
writeFileSync(join(dir, "gh"), `#!/bin/sh
case "$1 $2 $3 $4" in
  "api graphql --paginate --slurp") cat "$HOME/pages" ;;
  "api graphql -f query="*) cat "$HOME/comments" ;;
  *) exit 1 ;;
esac`, { mode: 0o755 });
for (const name of ["root", "worker"]) repo(name, { files: { "t3.json": GATE }, origin: true });
const original = git(worker, "rev-parse", "HEAD");
git(root, "switch", "-qc", "feature");
mkdirSync(join(root, "engineering/system"), { recursive: true });
for (const file of ["rules", "overview"]) writeFileSync(join(root, `engineering/system/${file}.md`), "shared");
writeFileSync(join(root, "epic.json"), '{"repos":{"root":{"path":"."},"worker":{"path":"../worker"}}}');
writeFileSync(join(root, "PRD.md"), "# Product");
const selected = commit(root, "add worker");
git(root, "switch", "-q", "main");
git(worker, "branch", "feature");
const pinned = { head: selected, path: "." };
const old = { head: original, path: "../worker" };
const continuation = [...program, ...system];
const before = () => [root, worker].map((path) => git(path, "show-ref"));
let moved; // the worker's commit outside the program

test("the launch of an epic starts each member at its base in the map of the base asked for", async () => {
  const epic = await configOf(root, "feature").run();
  const args = ["--base", "feature", ...system, "--launch", "epic", "--t3"];
  starts(check(args), { root: epic.repos.root.base, worker: epic.repos.worker.base });
  assert.match(check(args, [list[0]]).stderr, /No active T3 project.*worker/);
  assert.match(check(["--launch", "epic", "--t3"]).stderr, /no readable epic.json/);
  assert.match(check(["--base", "feature", ...system]).stderr, /Working files differ/);
});

test("a program is read from its issue: either argument without the other is refused", async () => {
  for (const half of [["--program", "p"], ["--issue", issue], ["--program", "p", "--issue", " "]])
    assert.match(check(half).stderr, /--program and --issue go together/);
});

test("a program a cancellation left with a pinned goal and no branches starts there, and the check of one under way moves no ref", async () => {
  ledger({});
  writeFileSync(join(dir, "name"), JSON.stringify([{ key: branch + "/name", value: { initialRoot: selected, headline: "Product" } }]));
  starts(check([...launch, ...program]), { root: selected, worker: original });
  git(root, "switch", "-qc", branch, "feature");
  ledger({}, mark(`root=${selected}`));
  assert.match(check(program).stderr, /Invalid or conflicting starting records/);
  ledger({ root: pinned });
  assert.match(check(["--base", branch, ...system]).stderr, /names no commit.*worker/);
  const refs = before();
  const added = check(continuation);
  assert.match(added.stdout, /Program route at program\/p: epic/);
  starts(added, (await resume()).heads);
  assert.deepEqual(before(), refs);
  moved = commit(worker, "unrelated work");
  starts(check(continuation), { root: selected, worker: moved });
  const explicit = await resume("feature");
  assert.equal(explicit.heads.worker, original);
  starts(check([...continuation, "--base", "feature"]), explicit.heads);
});

test("a recorded member of that program with no program branch starts at its own saved commit, from the main checkout too", async () => {
  ledger({ root: pinned, worker: old });
  const recovered = await resume();
  assert.deepEqual(recovered.heads, { root: selected, worker: original });
  starts(check(continuation), recovered.heads);
  assert.equal(git(worker, "branch", "--list", branch), "");
  assert.equal(git(worker, "rev-parse", "HEAD"), moved);
  // Launch from the main checkout. The program branch belongs in its own worktree.
  git(root, "switch", "-q", "main");
  starts(check([...launch, ...program]), recovered.heads);
  const prepared = await setupOf(root, branch, undefined, "run", recovered, issue).run();
  assert.equal(git(prepared.places.worker, "rev-parse", "HEAD"), original);
  starts(check(continuation, list, prepared.worktree), recovered.heads);
});

// The CLI can fetch objects, but only the workflow may advance the branch after verifying milestone history.
test("a tip of that program on origin newer than the local one is where the launch starts, and no local ref moves", async () => {
  git(root, "push", "-q", "origin", branch);
  const author = join(dir, "o/author");
  git(dir, "clone", "-qb", branch, root + ".git", author);
  git(author, "rm", "PRD.md");
  const next = commit(author, "retire goal");
  git(author, "push", "-q", "origin", branch);
  const other = mark("invalid");
  const history = (record) => ledger({ root: pinned, worker: record }, { ...other, viewerDidAuthor: false }, { ...other, lastEditedAt: "today" });
  const unchanged = before();
  const remote = [...launch, ...program, "--goal", "PRD.md"];
  history({ ...old, path: "../other" });
  assert.match(check(remote).stderr, /Restore the path for worker/);
  history(old);
  starts(check(remote), { root: next, worker: original });
  assert.deepEqual(before(), unchanged);
});
