// Independent processes find resources by the same identity after a lost startup reply.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { git, records } from "./test-runtime.mjs";

const tmp = process.env.TMPDIR = process.env.HOME = mkdtempSync(join(tmpdir(), "stand-contract-"));
const root = join(tmp, "o", "store");
const { standUp, scriptOn, stopStands, doorsOf } = await import("./program-stack.mjs");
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
    const second = await up();
    assert.equal(second.up.code, 0);
    assert.equal(first.stand.env.EPIC_STATE, second.stand.env.EPIC_STATE);
    assert.deepEqual(resources(id), original);
    assert.doesNotMatch(second.up.tail, /trial-login/);
    assert.doesNotMatch(readFileSync(join(tmp, ".t3/workflow-files", id, `stand-${id}/1/stack-up.log`), "utf8"), /trial-login/);
    return second.stand;
  };
  const [ready, cancelled] = await Promise.all([start("ready"), start("cancelled"), start("partial")]);
  assert.match(await doorsOf(ready).run(), /trial-login/);
  await stopStands("partial").run();
  assert.deepEqual(resources("partial"), []);
  assert.equal((await scriptOn(ready, "stack-e2e").run()).code, 0);
  await stopStands("cancelled").run();
  assert.deepEqual(resources("cancelled"), []);
  // Crash after the stop before deleting its record.
  records.set("stands/cancelled/cancelled", cancelled);
  await stopStands("cancelled").run();
  assert.ok(!records.has("stands/cancelled/cancelled"));
  assert.equal((await scriptOn(ready, "stack-e2e").run()).code, 0);
  await stopStands("ready").run();
  assert.deepEqual(resources("ready"), []);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
