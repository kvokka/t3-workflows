// The bootstrap and launch checks follow the same program as setup and recovery,
// without creating program branches or borrowing a moving HEAD for an old member.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { git, records } from "./test-runtime.mjs";
import { configOf } from "./epic-repos.mjs";
import { basePair } from "./program-bases.mjs";
import { setupOf } from "./program-places.mjs";
import { resumeOf } from "./program-resume.mjs";

const dir = process.env.HOME = mkdtempSync(join(tmpdir(), "project-program-"));
process.env.PATH = dir + ":" + process.env.PATH;
const root = join(dir, "o/root"), worker = join(dir, "o/worker");
const cli = fileURLToPath(new URL("./project.mjs", import.meta.url));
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
const key = branch + "/bases";
const ledger = (value) => {
  records.set(key, value);
  writeFileSync(join(dir, "records"), JSON.stringify([{ key: key + "-other", value: {} }, { key, value }]));
};
const system = ["--system", "root,worker"];
const launch = ["--launch", "program", "--t3", ...system];
const resume = (base) => resumeOf("p", branch, root, base, null, [], "run").run();
T3.runs = () => Effect.succeed([]);

try {
  writeFileSync(join(dir, "t3"), `#!/bin/sh
test "$PWD/$T3CODE_HOME" = "$EXPECTED_HOME" || exit 1
case "$*" in
  "workflow store list ${key} --json") cat "$HOME/records" ;;
  "workflow store list ${branch}/name --json") cat "$HOME/name" ;;
  *) exit 1 ;;
esac`, { mode: 0o755 });
  writeFileSync(join(dir, "gh"), `#!/bin/sh
test "$1 $2 $3 $4" = "api graphql --paginate --slurp" || exit 1
cat "$HOME/pages"`, { mode: 0o755 });
  for (const path of [root, worker]) {
    git(dir, "init", "-qb", "main", path);
    writeFileSync(join(path, "t3.json"), '{"scripts":[{"name":"ci","command":"true"}]}');
    commit(path, path === root ? "product" : "worker");
  }
  const original = git(worker, "rev-parse", "HEAD");
  git(root, "switch", "-qc", "feature");
  mkdirSync(join(root, "engineering/system"), { recursive: true });
  for (const file of ["rules", "overview"]) writeFileSync(join(root, `engineering/system/${file}.md`), "shared");
  writeFileSync(join(root, "epic.json"), '{"repos":{"root":{"path":"."},"worker":{"path":"../worker"}}}');
  writeFileSync(join(root, "PRD.md"), "# Product");
  const selected = commit(root, "add worker");
  git(root, "switch", "-q", "main");
  git(worker, "branch", "feature");
  const epic = await configOf(root, "feature").run();
  const args = ["--base", "feature", ...system, "--launch", "epic", "--t3"];
  starts(check(args), { root: epic.repos.root.base, worker: epic.repos.worker.base });
  assert.match(check(args, [list[0]]).stderr, /No active T3 project.*worker/);
  assert.match(check(["--launch", "epic", "--t3"]).stderr, /no readable epic.json/);
  assert.match(check(["--base", "feature", ...system]).stderr, /Working files differ/);

  // A cancellation can leave a pinned goal and no branches yet.
  ledger({});
  writeFileSync(join(dir, "name"), JSON.stringify([{ key: branch + "/name", value: { initialRoot: selected, headline: "Product" } }]));
  starts(check([...launch, "--program", "p"]), { root: selected, worker: original });
  git(root, "switch", "-qc", branch, "feature");
  const pinned = { head: selected, path: "." };
  ledger({ root: selected });
  assert.match(check(["--program", "p"]).stderr, /Invalid starting records/);
  ledger({ root: pinned });
  assert.match(check(["--base", branch, ...system]).stderr, /names no commit.*worker/);
  const continuation = ["--program", "p", ...system];
  const before = () => [root, worker].map((path) => git(path, "show-ref"));
  const refs = before();
  const added = check(continuation);
  assert.match(added.stdout, /Program route at program\/p: epic/);
  starts(added, (await resume()).heads);
  assert.deepEqual(before(), refs);
  const moved = commit(worker, "unrelated work");
  starts(check(continuation), { root: selected, worker: moved });
  const explicit = await resume("feature");
  assert.equal(explicit.heads.worker, original);
  starts(check([...continuation, "--base", "feature"]), explicit.heads);

  // A recorded member with no program branch must start at its own saved commit.
  const old = { head: original, path: "../worker" };
  ledger({ root: pinned, worker: old });
  const recovered = await resume();
  assert.deepEqual(recovered.heads, { root: selected, worker: original });
  starts(check(continuation), recovered.heads);
  assert.equal(git(worker, "branch", "--list", branch), "");
  assert.equal(git(worker, "rev-parse", "HEAD"), moved);
  // Launch from the main checkout. The program branch belongs in its own worktree.
  git(root, "switch", "-q", "main");
  starts(check([...launch, "--program", "p"]), recovered.heads);
  const prepared = await setupOf(root, branch, undefined, "run", recovered).run();
  assert.equal(git(prepared.places.worker, "rev-parse", "HEAD"), original);
  starts(check(continuation, list, prepared.worktree), recovered.heads);

  // The advertised tip is newer than the local program. The CLI can fetch objects,
  // but only the workflow may advance the branch after verifying milestone history.
  for (const path of [root, worker]) {
    git(dir, "clone", "-q", "--bare", path, path + ".git");
    git(path, "remote", "add", "origin", path + ".git");
  }
  const author = join(dir, "o/author");
  git(dir, "clone", "-qb", branch, root + ".git", author);
  git(author, "rm", "PRD.md");
  const next = commit(author, "retire goal");
  git(author, "push", "-q", "origin", branch);
  const page = (...nodes) => ({ data: { resource: { comments: { nodes } } } });
  const mark = (pairs) => ({ body: `<!-- t3 program p bases ${pairs} -->`, viewerDidAuthor: true });
  const other = mark("invalid");
  const history = (record) => writeFileSync(join(dir, "pages"), JSON.stringify([
    page({ ...other, viewerDidAuthor: false }, { ...other, lastEditedAt: "today" }, mark(basePair("root", pinned))),
    page(mark(basePair("worker", record))),
  ]));
  const unchanged = before();
  const remote = [...launch, "--program", "p", "--goal", "PRD.md", "--issue", "https://github.com/o/root/issues/1"];
  history({ ...old, path: "../other" });
  assert.match(check(remote).stderr, /Restore the path for worker/);
  history(old);
  starts(check(remote), { root: next, worker: original });
  assert.deepEqual(before(), unchanged);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
