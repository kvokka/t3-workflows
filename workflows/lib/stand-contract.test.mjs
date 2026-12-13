// Separate script processes share only the specific stand's state. Files model disposable services.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { records } from "./test-runtime.mjs";

const tmp = process.env.TMPDIR = process.env.HOME = mkdtempSync(join(tmpdir(), "stand-contract-"));
const root = join(tmp, "o", "store");
const { standUp, scriptOn, stopStands, doorsOf } = await import("./program-stack.mjs");
const git = (...args) => execFileSync("git", args, { cwd: root });
try {
  mkdirSync(root, { recursive: true });
  git("init", "-qb", "main");
  const scripts = [
    { name: "stack-up", command: `set -eu
      touch "$TMPDIR/$EPIC_ID"
      if test "$EPIC_ID" = partial; then echo "Enable local access" >&2; exit 75; fi
      echo "https://$EPIC_ID.example.org trial-login" > "$EPIC_STATE/doors"
      cat "$EPIC_STATE/doors"` },
    { name: "stack-e2e", command: 'test "$(cat "$EPIC_STATE/doors")" = "https://$EPIC_ID.example.org trial-login" && test -e "$TMPDIR/$EPIC_ID"' },
    { name: "stack-down", command: 'rm -f "$TMPDIR/$EPIC_ID" "$EPIC_STATE/doors"' },
  ];
  writeFileSync(join(root, "t3.json"), JSON.stringify({ scripts }));
  git("add", "t3.json");
  git("-c", "user.name=t", "-c", "user.email=t@example.org", "commit", "-qm", "test: stand");
  const start = async (id) => {
    const branch = `epic/${id}`;
    const worktree = join(tmp, "o", id);
    git("worktree", "add", "-qb", branch, worktree);
    const c = { setup: { places: { root: worktree }, repos: {} }, run: { id } };
    const repos = [{ repo: "root", head: git("rev-parse", branch).toString().trim() }];
    const { stand, up } = await standUp(c, { branch, repos }, "1").run();
    assert.equal(up.code, id === "partial" ? 75 : 0);
    assert.doesNotMatch(up.tail, /trial-login/);
    assert.doesNotMatch(readFileSync(join(tmp, `stand-${id}/1/stack-up.log`), "utf8"), /trial-login/);
    return stand;
  };
  const [ready, partial] = await Promise.all([start("ready"), start("partial")]);
  assert.ok(existsSync(join(tmp, "partial")));
  assert.match(await doorsOf(ready).run(), /trial-login/);
  await stopStands("partial").run();
  assert.ok(!existsSync(join(tmp, "partial")));
  // Crash after the stop before deleting its record.
  records.set("stands/partial/partial", partial);
  await stopStands("partial").run();
  assert.ok(!records.has("stands/partial/partial"));
  assert.equal((await scriptOn(ready, "stack-e2e").run()).code, 0);
  await stopStands("ready").run();
  assert.ok(!existsSync(join(tmp, "ready")));
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
