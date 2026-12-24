// Independent processes find resources by the same identity after a lost startup reply.
import assert from "node:assert/strict";
import { closeSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { git, records } from "../support/runtime.mjs";
import { sandbox } from "../support/repos.mjs";

const { dir: tmp, repo, cleanup: removeFiles } = sandbox("stand-contract");
after(removeFiles);
process.env.TMPDIR = tmp;
const { standUp, scriptOn, stopStands, addresses } = await import("../../workflows/src/program/stack.mjs");
const scripts = [
  { name: "stack-up", command: `set -eu
      test "$EPIC_ROOT" = "$EPIC_REPO_ROOT"
      if ! test -f "$EPIC_STATE/resource"; then
        mktemp "$HOME/$EPIC_ID.XXXXXX" > "$EPIC_STATE/resource"
        if test "$EPIC_ID" != ready; then echo "Enable local access" >&2; exit 75; fi
      fi
      test -f "$(cat "$EPIC_STATE/resource")"
      echo "https://$EPIC_ID.example.org trial-login" > "$EPIC_STATE/doors"
      cat "$EPIC_STATE/doors"` },
  { name: "stack-e2e", command: 'test "$(cat "$EPIC_STATE/doors")" = "https://$EPIC_ID.example.org trial-login" && test -f "$(cat "$EPIC_STATE/resource")"' },
  { name: "stack-down", command: `set -eu
      test "$EPIC_ROOT" = "$EPIC_REPO_ROOT"
      if test -f "$EPIC_STATE/resource"; then
        rm -f "$(cat "$EPIC_STATE/resource")" "$EPIC_STATE/resource" "$EPIC_STATE/doors"
      fi` },
];
const root = repo("store", { files: { "t3.json": JSON.stringify({ scripts }) } });
const resources = (id) => readdirSync(tmp).filter((file) => file.startsWith(id + "."));
const start = async (id) => {
  const branch = `epic/${id}`;
  const worktree = join(tmp, "o", id);
  git(root, "worktree", "add", "-qb", branch, worktree);
  const c = { setup: { places: { root: worktree }, repos: {} }, run: { id } };
  const repos = [{ repo: "root", head: git(root, "rev-parse", branch) }];
  const up = () => standUp(c, { branch, repos }, "1").run();
  const first = await up();
  assert.equal(first.up.code, id === "ready" ? 0 : 75);
  const original = resources(id);
  assert.equal(original.length, 1);
  if (id === "cancelled") return first.stand;
  // A service can still write through the descriptor it inherited before the replay.
  const stale = openSync(addresses(first.stand), "a");
  const second = await up();
  writeFileSync(stale, "orphan service");
  closeSync(stale);
  assert.doesNotMatch(readFileSync(addresses(second.stand), "utf8"), /orphan/);
  assert.equal(second.up.code, 0);
  assert.equal(first.stand.env.EPIC_STATE, second.stand.env.EPIC_STATE);
  assert.deepEqual(resources(id), original);
  assert.doesNotMatch(JSON.stringify(second.up), /trial-login/);
  assert.doesNotMatch(readFileSync(join(tmp, ".t3/workflow-files", id, `stand-${id}/1/stack-up.log`), "utf8"), /trial-login/);
  return second.stand;
};
const prefix = join(tmp, ".t3/workflow-files/ready/stand-ready/1/stack-e2e");
let ready, cancelled;

test("a start repeated after a lost reply finds its resource again, and the stand's login stays out of the journal and the log", async () => {
  [ready, cancelled] = await Promise.all([start("ready"), start("cancelled"), start("partial")]);
  assert.match(readFileSync(addresses(ready), "utf8"), /trial-login/);
  assert.equal(statSync(addresses(ready)).mode & 0o777, 0o600);
});

test("an unavailable log directory neither skips the cleanup nor makes a successful stop look failed (the stands above)", async () => {
  const partial = join(tmp, ".t3/workflow-files/partial/stand-partial/1");
  renameSync(partial, partial + ".saved");
  writeFileSync(partial, "occupied");
  const stopped = await stopStands("partial").run();
  assert.match(stopped, /Could not save .*stack-down/);
  assert.ok(!records.has("stands/partial/partial"));
  assert.deepEqual(resources("partial"), []);
  assert.equal((await scriptOn(ready, "stack-e2e").run()).code, 0);
});

test("a stop repeated after a crash before its record was deleted ends clean and leaves another stand up (the stands above)", async () => {
  await stopStands("cancelled").run();
  assert.deepEqual(resources("cancelled"), []);
  records.set("stands/cancelled/cancelled", cancelled);
  await stopStands("cancelled").run();
  assert.ok(!records.has("stands/cancelled/cancelled"));
  assert.equal((await scriptOn(ready, "stack-e2e").run()).code, 0);
});

test("a line without a newline stays whole in the private file and bounded in the journal (the stand `ready` above)", async () => {
  scripts[1].command = "head -c 1000000 /dev/zero | tr '\\0' x; printf end >&2";
  writeFileSync(join(ready.cwd, "t3.json"), JSON.stringify({ scripts }));
  const result = await scriptOn(ready, "stack-e2e").run();
  assert.equal(result.tail, "x".repeat(2997) + "end");
  assert.equal(result.said, "exited 0: " + result.tail);
  assert.equal(statSync(prefix + ".out").size, 1000000);
  assert.equal(readFileSync(prefix + ".log", "utf8"), "end");
});

test("a failed rename leaves the original bytes readable and the exit status untouched (the script above)", async () => {
  rmSync(prefix + ".log");
  mkdirSync(prefix + ".log");
  const failed = await scriptOn(ready, "stack-e2e").run();
  assert.equal(failed.code, 0);
  const path = /Could not save .*stack-e2e.log.*Inspect (.*)\./.exec(failed.tail)[1];
  assert.equal(readFileSync(path, "utf8"), "end");
  await stopStands("ready").run();
  assert.deepEqual(resources("ready"), []);
});
