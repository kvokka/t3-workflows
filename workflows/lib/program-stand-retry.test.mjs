// The test writer and startup repair both move the root before deployment.
// The E2E repair leaves the deployed system intact and runs the tests again.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { git, records, replay } from "./test-runtime.mjs";

const dir = process.env.HOME = process.env.TMPDIR = mkdtempSync(join(tmpdir(), "stand-retry-"));
const root = join(dir, "o", "shop");
const branch = "milestone/order-m1";
const history = replay();
const { checkOf } = await import("./program-stand.mjs");
const { standUp, stopStands } = await import("./program-stack.mjs");
try {
  process.env.GH_TOKEN = "synthetic";
  mkdirSync(root, { recursive: true });
  git(root, "init", "-qb", branch);
  const commit = (file, text) => {
    writeFileSync(join(root, file), text);
    git(root, "add", file);
    git(root, "commit", "-qm", file);
    return git(root, "rev-parse", "HEAD");
  };
  const restricted = 'test -z "$GH_TOKEN$GITHUB_TOKEN" && test "$EPIC_REPO_ROOT" = "$PWD" || exit 8';
  const scripts = [
    { name: "stack-build", command: `test "$GH_TOKEN" = synthetic && test "$EPIC_REPO_ROOT" = "$PWD" || exit 7
      head=$(git rev-parse HEAD)
      grep -qsx "$head" "$HOME/orders" || echo "$head" >> "$HOME/orders"` },
    { name: "stack-up", command: `${restricted}
      grep -qx "$(git rev-parse HEAD)" "$HOME/orders" && test -f stand-fix-1-1` },
    { name: "stack-down", command: restricted },
    { name: "stack-e2e", command: `${restricted}
      if test -f e2e-fix-1-1; then echo success; exit 0; fi
      echo 'first line'
      echo 'first diagnostic' >&2
      printf '%10000s' 'end of failure'
      exit 1` },
  ];
  const head = commit("t3.json", JSON.stringify({ scripts }));
  const runs = [];
  const commits = [head];
  T3.runs = () => Effect.succeed(runs);
  T3.start = ({ name: workflow }, input, { key }) => Effect.sync(() => {
    const id = key.split("/").at(-1);
    const head = commit(id, id);
    commits.push(head);
    records.set("run-results/" + id, { disposition: "passed", outcome: "OK", summary: id, worktree: root, branch, score: 10, head });
    runs.push({ id, key, workflow, title: id, status: "completed", endedAt: "now" });
    return { runId: id };
  });
  const c = { run: { id: "owner" }, input: { root }, setup: { places: { root }, repos: {} },
    n: 1, m: "m1", id: "order", milestone: { title: "CSV", task: "Export", e2e: { write: "CSV", run: { mode: "all" } } },
    heads: [], shows: [], prompts: { e2e: "", "stand-red": "", "e2e-red": "{{out}}" } };
  const stored = { branch, disposition: "passed", repos: [{ repo: "root", path: root, worktree: root, head }] };
  const result = await history.run(checkOf(c, {}, stored));
  assert.equal(result.failed, false);
  assert.equal(result.blocked, null);
  assert.deepEqual(runs.map((r) => r.id), ["e2e-write-1", "stand-fix-1-1", "e2e-fix-1-1"]);
  const orders = () => readFileSync(join(dir, "orders"), "utf8").trim().split("\n");
  assert.deepEqual(orders(), commits.slice(0, 3));
  const report = c.shows.at(-1);
  const logs = [...report.matchAll(/`([^`]+stack-e2e[^`]+)`/g)].map((m) => m[1]);
  assert.equal(new Set(logs).size, 4);
  const read = (suffix) => readFileSync(logs.find((file) => file.endsWith(suffix)), "utf8");
  assert.match(read("stack-e2e.out"), /^first line[^]*end of failure$/);
  assert.match(read("stack-e2e.log"), /^first diagnostic/);
  assert.equal(read("again.out"), "success\n");
  await stopStands("owner").run();
  const preview = await history.run(standUp(c, result.stored, "1"));
  assert.equal(preview.up.code, 0);
  assert.deepEqual(orders(), commits);
  await stopStands("owner").run();
} finally {
  rmSync(dir, { recursive: true, force: true });
}
