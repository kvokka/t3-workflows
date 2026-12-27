// What a run begins outside its sessions and the runs it waits for, once somebody has closed its issue: the scripts of a new worktree, and a push to each of
// several repositories.
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, afterEach, beforeEach, test } from "node:test";
import { GATE, provenTo, sandbox } from "../support/repos.mjs";
import { commands, git, records } from "../support/runtime.mjs";

const { beginExecution, endExecution, watch } = await import("../../workflows/src/engine/executions.mjs");
const { publishHeads } = await import("../../workflows/src/program/publish.mjs");
const { prepareWorktree } = await import("../../workflows/src/runs/worktrees.mjs");
const { dir, repo, cleanup } = sandbox("runs-closed");
after(cleanup);
let closed;
beforeEach(() => {
  records.clear();
  closed = false;
  beginExecution("run");
  watch("run", "https://github.com/o/shop/issues/1", Effect.gen(function* () { if (closed) return yield* Effect.fail(new Error("closed")); }));
});
afterEach(() => {
  commands.on = null;
  endExecution("run");
});

test("a new worktree gets no script of its setup once somebody has closed the issue, and the rest of them after that is open", async () => {
  const log = join(dir, "setup"), ready = join(dir, "ready");
  const shop = repo("shop", { files: { "t3.json": JSON.stringify({ scripts: [{ name: "setup", command: `echo ran >>'${log}'; test -e '${ready}'`, runOnWorktreeCreate: true }] }) } });
  const prepare = () => prepareWorktree(shop, "epic/run", git(shop, "rev-parse", "HEAD"), undefined, { id: "run" }).run();
  await assert.rejects(prepare(), /setup in \S+ exited 1/);
  closed = true;
  writeFileSync(ready, "");
  await assert.rejects(prepare(), /closed/);
  assert.equal(readFileSync(log, "utf8"), "ran\n");
  closed = false;
  assert.ok(existsSync(await prepare()));
});

test("no other repository gets a push once somebody closes the issue during the first one", async () => {
  const branch = "program/p", places = {};
  const repos = ["platform", "api", "web"].map((name) => {
    const path = places[name] = repo(name, { files: { "t3.json": GATE }, origin: true });
    git(path, "switch", "-qc", branch);
    git(path, "commit", "--allow-empty", "-qm", "work");
    provenTo(path, branch);
    return { repo: name, path, head: git(path, "rev-parse", "HEAD") };
  });
  commands.on = (file, args) => { if (file === "git" && args[0] === "push") closed = true; };
  const pushed = () => repos.map(({ path }) => git(`${path}.git`, "branch", "--list", branch) !== "");
  await assert.rejects(publishHeads("run", branch, repos, places).run(), /closed/);
  assert.deepEqual(pushed(), [true, false, false]);
  commands.on = null;
  closed = false;
  await publishHeads("run", branch, repos, places).run();
  assert.deepEqual(pushed(), [true, true, true]);
});
