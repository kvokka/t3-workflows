// What the workflow and a project's stand tasks owe each other. That is the environment they get, the resources they
// find again under the same identity after a lost reply, and where all they print is kept.
import assert from "node:assert/strict";
import { closeSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { sandbox, tasks } from "../support/repos.mjs";
import { commands, git, records } from "../support/runtime.mjs";

const { scriptsIn } = await import("../../src/project/scripts.mjs");
const { standUp, ran, stopStands, addresses } = await import("../../src/program/stack.mjs");

// A product with these stand tasks. `start(id)` brings up the stand of the epic `id`, whose worktree is its own.
const product = (t, scripts) => {
  const { dir, repo, cleanup } = sandbox("stand-contract");
  t.after(cleanup);
  records.clear();
  commands.on = null;
  const root = repo("store", { files: { "tasks.toml": tasks(scripts) } });
  const start = async (id) => {
    const branch = `epic/${id}`;
    const worktree = join(dir, "o", id);
    if (!git(root, "branch", "--list", branch)) git(root, "worktree", "add", "-qb", branch, worktree);
    const c = { setup: { places: { platform: worktree }, repos: {} }, run: { id }, heads: [], shows: [] };
    return standUp(c, { branch, repos: [{ repo: "platform", path: root, head: git(root, "rev-parse", branch) }] }, "1").run();
  };
  return { dir, start };
};
const printedBy = (dir, id, file) => join(dir, ".t3/workflow-files", id, `stand-${id}/1`, file);

// Every epic but `ready` needs an access of the owner first. The resource is made before that is found out.
const RESOURCES = {
  "stand:up": `set -eu
    test "$STAND_REPO_PLATFORM" = "$PWD"
    if ! test -f "$STAND_STATE/resource"; then
      mktemp "$HOME/$STAND_ID.XXXXXX" > "$STAND_STATE/resource"
      if test "$STAND_ID" != ready; then echo "Enable local access" >&2; exit 75; fi
    fi
    test -f "$(cat "$STAND_STATE/resource")"
    echo "https://$STAND_ID.example.org trial-login" > "$STAND_STATE/doors"
    cat "$STAND_STATE/doors"`,
  "stand:e2e": 'test "$(cat "$STAND_STATE/doors")" = "https://$STAND_ID.example.org trial-login" && test -f "$(cat "$STAND_STATE/resource")"',
  // It runs in a copy of the commit the stand started from.
  "stand:down": `set -eu
    test "$STAND_REPO_PLATFORM" = "$PWD"
    if test -f "$STAND_STATE/resource"; then
      rm -f "$(cat "$STAND_STATE/resource")" "$STAND_STATE/resource" "$STAND_STATE/doors"
    fi`,
};
const resources = (dir, id) => readdirSync(dir).filter((file) => file.startsWith(`${id}.`));

// The project's script of the tests, run on the stand.
const tested = async (stand) => ran(stand, "stack-e2e", (await scriptsIn(stand.cwd, stand.head, true))["stand:e2e"]).run();

test("a start repeated after a lost reply finds its resource again, and the stand's login stays out of the journal and the log", async (t) => {
  const { dir, start } = product(t, RESOURCES);
  // A run cancelled during the start leaves half a stand: its record is there before the script runs.
  const starts = [];
  commands.on = (file, args, { env }) => {
    if (file === "sh" && args.some((arg) => arg.endsWith(" stand:up"))) {
      assert.ok(records.has(`stands/${env.STAND_ID}/${env.STAND_ID}`));
      starts.push(env.STAND_ID);
    }
  };
  await Promise.all(["ready", "partial"].map(async (id) => {
    const first = await start(id);
    assert.equal(first.up.code, id === "ready" ? 0 : 75);
    const made = resources(dir, id);
    assert.equal(made.length, 1);
    // A service can still write through the descriptor it inherited before the replay.
    const stale = openSync(addresses(first.stand), "a");
    const second = await start(id);
    writeFileSync(stale, "orphan service");
    closeSync(stale);
    assert.equal(second.up.code, 0);
    assert.equal(first.stand.env.STAND_STATE, second.stand.env.STAND_STATE);
    assert.deepEqual(resources(dir, id), made);
    const doors = addresses(second.stand);
    assert.equal(readFileSync(doors, "utf8"), `https://${id}.example.org trial-login\n`);
    assert.equal(statSync(doors).mode & 0o777, 0o600);
    assert.doesNotMatch(JSON.stringify(second.up), /trial-login/);
    assert.doesNotMatch(readFileSync(printedBy(dir, id, "stack-up.log"), "utf8"), /trial-login/);
  }));
  assert.deepEqual(starts.sort(), ["partial", "partial", "ready", "ready"]);
});

test("an unavailable log directory neither skips the cleanup nor makes a successful stop look failed", async (t) => {
  const { dir, start } = product(t, RESOURCES);
  // The output that has no place in the log directory stays in the temporary one.
  const { TMPDIR } = process.env;
  t.after(() => TMPDIR === undefined ? delete process.env.TMPDIR : process.env.TMPDIR = TMPDIR);
  process.env.TMPDIR = dir;
  const [ready] = await Promise.all([start("ready"), start("partial")]);
  const logs = dirname(printedBy(dir, "partial", "stack-down.out"));
  renameSync(logs, `${logs}.saved`);
  writeFileSync(logs, "occupied");
  assert.match(await stopStands("partial").run(), /Could not save .*stack-down/);
  assert.ok(!records.has("stands/partial/partial"));
  assert.deepEqual(resources(dir, "partial"), []);
  assert.equal((await tested(ready.stand)).code, 0);
});

test("a stop repeated after a crash before its record was deleted ends clean and leaves another stand up", async (t) => {
  const { dir, start } = product(t, RESOURCES);
  const [ready] = await Promise.all([start("ready"), start("cancelled")]);
  const saved = records.get("stands/cancelled/cancelled");
  await stopStands("cancelled").run();
  assert.deepEqual(resources(dir, "cancelled"), []);
  records.set("stands/cancelled/cancelled", saved);
  await stopStands("cancelled").run();
  assert.ok(!records.has("stands/cancelled/cancelled"));
  assert.equal((await tested(ready.stand)).code, 0);
});

test("the stand tasks get the stand's own variables and none of the server's, but for the GitHub token of the build request, which no command line shows", async (t) => {
  const names = ["stand:build", "stand:up", "stand:e2e", "stand:down"];
  const { dir, start } = product(t, Object.fromEntries(names.map((name) =>
    [name, `env > "$HOME/${name}"${name === "stand:e2e" ? "; exit 3" : name === "stand:build" ? "; echo $GH_TOKEN | tee /dev/stderr" : ""}`])));
  const server = { SERVER_ONLY: "server", GH_TOKEN: "synthetic-token", PATH: process.env.PATH, HOME: dir };
  t.mock.property(process, "env", server);
  // Check the environment at the shell boundary. mise adds variables of its own before a task runs.
  const sent = new Map();
  commands.on = (file, args, { env }) => {
    assert.ok(!args.some((arg) => arg.includes(server.GH_TOKEN)));
    const task = file === "sh" && args.find((arg) => arg.includes("mise run "))?.match(/stand:\w+/)?.[0];
    if (task) sent.set(task, Object.keys(env).sort());
  };
  const { stand } = await start("bare");
  // What it prints goes to a file and to the journal, neither of which may hold the token.
  for (const end of ["out", "log"]) assert.match(readFileSync(printedBy(dir, "bare", `stack-build.${end}`), "utf8"), /\[secret\]\n$/);
  const failed = await tested(stand);
  assert.match(failed.said, /^exited 3: .*task failed/);
  await stopStands("bare").run();
  const own = ["HOME", "PATH", "STAND_EVIDENCE", "STAND_ID", "STAND_REPO_PLATFORM", "STAND_STATE"];
  for (const name of names) {
    const variables = Object.fromEntries(readFileSync(join(dir, name), "utf8").trim().split("\n").map((line) => line.split("=", 2)));
    assert.deepEqual(sent.get(name), name === "stand:build" ? ["GH_TOKEN", ...own] : own, name);
    assert.equal(variables.SERVER_ONLY, undefined);
    assert.equal(variables.GH_TOKEN, name === "stand:build" ? server.GH_TOKEN : undefined);
    assert.equal(variables.STAND_ID, "bare");
  }
});

test("a line without a newline stays whole in the private file and bounded in the journal, and a file that cannot be replaced leaves it readable elsewhere", async (t) => {
  const { dir, start } = product(t, { "stand:up": "true", "stand:down": "true", "stand:e2e": "head -c 1000000 /dev/zero | tr '\\0' x; printf end >&2" });
  const { stand } = await start("ready");
  const result = await tested(stand);
  assert.equal(result.tail, "x".repeat(2997) + "end");
  assert.equal(result.said, `exited 0: ${result.tail}`);
  assert.equal(statSync(printedBy(dir, "ready", "stack-e2e.out")).size, 1000000);
  const log = printedBy(dir, "ready", "stack-e2e.log");
  assert.equal(readFileSync(log, "utf8"), "end");
  rmSync(log);
  mkdirSync(log);
  const unsaved = await tested(stand);
  assert.equal(unsaved.code, 0);
  assert.equal(readFileSync(/Could not save .*stack-e2e.log.*Inspect (.*)\./.exec(unsaved.tail)[1], "utf8"), "end");
});

test("mise starts a private stand and stops it from its original commit, including a partial start", async (t) => {
  const { dir, start } = product(t, {
    "stand:up": 'echo trial-login; test "$STAND_ID" = ready || exit 75',
    "stand:down": 'echo "$STAND_ID" >> "$HOME/stopped"',
  });
  for (const id of ["ready", "partial"]) {
    const { up, stand } = await start(id);
    assert.equal(up.code, id === "ready" ? 0 : 75);
    assert.doesNotMatch(JSON.stringify(up), /trial-login/);
    assert.equal(readFileSync(addresses(stand), "utf8"), "trial-login\n");
    writeFileSync(join(stand.cwd, "tasks.toml"), 'down = "false"');
    git(stand.cwd, "commit", "-qam", "test: change the stand");
    await stopStands(id).run();
  }
  assert.equal(readFileSync(join(dir, "stopped"), "utf8"), "ready\npartial\n");
});
