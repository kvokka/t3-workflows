// Independent processes find resources by the same identity after a lost startup reply.
import assert from "node:assert/strict";
import { closeSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { git, records } from "./test-runtime.mjs";

const tmp = process.env.TMPDIR = process.env.HOME = mkdtempSync(join(tmpdir(), "stand-contract-"));
const root = join(tmp, "o", "store");
const { standUp, scriptOn, stopStands, addresses } = await import("./program-stack.mjs");
try {
  mkdirSync(root, { recursive: true });
  git(root, "init", "-qb", "main");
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
  writeFileSync(join(root, "t3.json"), JSON.stringify({ scripts }));
  git(root, "add", "t3.json");
  git(root, "commit", "-qm", "test: stand");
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
  const [ready, cancelled] = await Promise.all([start("ready"), start("cancelled"), start("partial")]);
  assert.match(readFileSync(addresses(ready), "utf8"), /trial-login/);
  assert.equal(statSync(addresses(ready)).mode & 0o777, 0o600);
  // An unavailable log directory must not skip cleanup or imply that a successful stop failed.
  const partial = join(tmp, ".t3/workflow-files/partial/stand-partial/1");
  renameSync(partial, partial + ".saved");
  writeFileSync(partial, "occupied");
  const stopped = await stopStands("partial").run();
  assert.match(stopped, /Could not save .*stack-down/);
  assert.ok(!records.has("stands/partial/partial"));
  assert.deepEqual(resources("partial"), []);
  assert.equal((await scriptOn(ready, "stack-e2e").run()).code, 0);
  await stopStands("cancelled").run();
  assert.deepEqual(resources("cancelled"), []);
  // Crash after the stop before deleting its record.
  records.set("stands/cancelled/cancelled", cancelled);
  await stopStands("cancelled").run();
  assert.ok(!records.has("stands/cancelled/cancelled"));
  assert.equal((await scriptOn(ready, "stack-e2e").run()).code, 0);
  // A line without a newline remains complete in the private file and bounded in the journal.
  scripts[1].command = "head -c 1000000 /dev/zero | tr '\\0' x; printf end >&2";
  writeFileSync(join(ready.cwd, "t3.json"), JSON.stringify({ scripts }));
  const result = await scriptOn(ready, "stack-e2e").run();
  assert.equal(result.tail, "x".repeat(2997) + "end");
  assert.equal(result.said, "exited 0: " + result.tail);
  const prefix = join(tmp, ".t3/workflow-files/ready/stand-ready/1/stack-e2e");
  assert.equal(statSync(prefix + ".out").size, 1000000);
  assert.equal(readFileSync(prefix + ".log", "utf8"), "end");
  // A failed rename must leave the original bytes accessible and the exit status untouched.
  rmSync(prefix + ".log");
  mkdirSync(prefix + ".log");
  const failed = await scriptOn(ready, "stack-e2e").run();
  assert.equal(failed.code, 0);
  const path = /Could not save .*stack-e2e.log.*Inspect (.*)\./.exec(failed.tail)[1];
  assert.equal(readFileSync(path, "utf8"), "end");
  await stopStands("ready").run();
  assert.deepEqual(resources("ready"), []);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
