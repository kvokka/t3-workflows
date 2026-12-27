// The credentials of the server in what its programs print: each way a program runs, with a real one that prints all it got.
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, beforeEach, test } from "node:test";
import { sandbox } from "../support/repos.mjs";
import "../support/runtime.mjs";

const { afterOthers, exec } = await import("../../workflows/src/engine/exec.mjs");
const { git: read } = await import("../../workflows/src/git/read.mjs");
const { git } = await import("../../workflows/src/git/tree.mjs");
const { call } = await import("../../workflows/src/project/programs.mjs");
const { dir, repo, cleanup } = sandbox("secrets");
const SECRETS = { NPM_TOKEN: "synthetic-first", DB_PASSWORD: 'synthetic "second"/x' };
beforeEach(() => Object.assign(process.env, SECRETS));
after(() => {
  for (const name of Object.keys(SECRETS)) delete process.env[name];
  cleanup();
});
// Prints both as they are, the second one also as JSON and as an address have it, and the cause of its failure.
const FORMS = 'echo "$NPM_TOKEN $DB_PASSWORD"; echo \'{"p":"synthetic \\"second\\"/x"}\'; echo "https://me:pass@host/?p=synthetic%20%22second%22%2Fx"';
const shop = repo("shop");
const loud = join(dir, "loud");
writeFileSync(loud, `#!/bin/sh\n${FORMS}\n{ ${FORMS}; echo "the disk is full"; } >&2\nexit "$1"\n`);
chmodSync(loud, 0o755);
const clean = (text) => assert.doesNotMatch(text, /synthetic|me:pass/);

test("what a program prints for people has no credential of the server, in whatever form, and keeps the cause", async () => {
  for (const run of [() => exec(loud, ["1"], shop), () => afterOthers(shop, loud, ["1"]), () => exec(loud, ["1"], shop, { ...process.env })]) {
    const { code, out, stderr } = await run().run();
    assert.equal(code, 1);
    for (const text of [out, stderr]) {
      clean(text);
      assert.match(text, /^\[secret\] \[secret\]\n\{"p":"\[secret\]"\}\nhttps:\/\/host\/\?p=\[secret\]\n[^]*the disk is full/);
    }
  }
  // What a caller parses stays as it is, and the messages beside it do not.
  const { stdout, stderr } = await exec(loud, ["0"], shop).run();
  assert.match(stdout, /synthetic-first/);
  clean(stderr);
  const failed = await call(loud, ["1"]);
  for (const text of [failed.stdout, failed.stderr]) clean(text);
  assert.match(failed.stderr, /the disk is full/);
  clean((await call(loud, ["0"])).stderr);
});

test("a hook or an alias of Git that prints its environment puts no credential into an error, nor into the cause of one", async () => {
  mkdirSync(join(dir, "hooks"), { recursive: true });
  writeFileSync(join(dir, "hooks/pre-commit"), `#!/bin/sh\nexec '${loud}' 1\n`, { mode: 0o755 });
  const refused = async (running) => {
    const error = await running.then(assert.fail, (cause) => cause);
    for (let cause = error; cause; cause = cause.cause) clean(`${cause.message}\n${cause.stack}\n${JSON.stringify(cause)}`);
    assert.match(error.message, /the disk is full/);
  };
  await refused(git(shop, "-c", `core.hooksPath=${join(dir, "hooks")}`, "-c", "user.name=t", "-c", "user.email=t@example.org", "commit", "--allow-empty", "-m", "x").run());
  await refused(read(shop, ["-c", `alias.loud=!'${loud}' 1`, "loud"]));
  await refused(read(shop, ["-c", `alias.loud=!'${loud}' 1 2>&1 1>/dev/null`, "loud"]));
});

test("a Git status that fails before a script keeps the cause that Git printed to standard output", async (t) => {
  const { stillHere, tree } = await import("../../workflows/src/git/tree.mjs");
  const bin = join(dir, "status");
  mkdirSync(bin);
  writeFileSync(join(bin, "git"), '#!/bin/sh\necho "le disque est plein à présent $NPM_TOKEN"\nexit 1\n', { mode: 0o755 });
  t.mock.property(process, "env", { ...process.env, PATH: `${bin}:${process.env.PATH}` });
  for (const look of [stillHere({ worktree: shop }, {}, "run"), () => tree(shop).run()]) {
    process.env.NPM_TOKEN = "clé-synthétique";
    await assert.rejects(look(), /le disque est plein à présent \[secret\]$/);
  }
});

test("a value of less than six characters is no secret, so a text keeps its words", async () => {
  for (const [value, said] of [["disk ", /the disk is full/], ["disk i", /the \[secret\]s full/]]) {
    process.env.CI_KEY = value;
    try {
      assert.match((await exec(loud, ["1"], shop).run()).out, said);
    } finally {
      delete process.env.CI_KEY;
    }
  }
});

test("the excerpt of a log has no credential, also when it could be read", async (t) => {
  const { commands } = await import("../support/runtime.mjs");
  const { ciOf } = await import("../../workflows/src/ci/ci.mjs");
  t.after(() => { commands.on = null; });
  commands.on = file => file === "tail" ? "error: build failed " + SECRETS.NPM_TOKEN : undefined;
  const result = await ciOf(1, { run: "test", ci: "exit 1", logs: dir, setup: {worktree: shop}, budgets: {ci: 5} }).run();
  assert.match(result.excerpt, /build failed/);
  assert.equal(result.excerpt.includes(SECRETS.NPM_TOKEN), false);
});

test("the author of the commits is told without a credential", async (t) => {
  const { accessOf } = await import("../../workflows/src/project/host.mjs");
  const { replay } = await import("../support/runtime.mjs");
  const { step } = await import("../../workflows/src/engine/step.mjs");
  const saved = T3.step;
  t.after(() => { T3.step = saved; });
  t.mock.property(process, "env", { ...process.env, GIT_COMMITTER_NAME: SECRETS.NPM_TOKEN });
  const history = replay();
  await history.run(step("access", {returns:Schema.String}, accessOf([shop])));
  assert.equal(history.journal.get("access").includes(SECRETS.NPM_TOKEN), false);
});

test("an error of Git has no password of the address that a command took", async (t) => {
  const { publish } = await import("../../workflows/src/evidence/publish.mjs");
  const { commands, refused } = await import("../support/runtime.mjs");
  t.after(() => { commands.on = null; });
  commands.on = (file, args) => file !== "git" ? undefined
    : args[0] === "remote" ? `https://octocat:${SECRETS.NPM_TOKEN}@github.com/o/shop.git` : args[0] === "push" ? refused("remote: quota exceeded") : undefined;
  const { message } = await publish("run", shop, { path: shop, head: "HEAD" }, "qa/demo/m1").run().then(assert.fail, (cause) => cause);
  assert.match(message, /^git push .* https:\/\/github\.com\/o\/shop\.git HEAD:refs\/heads\/qa\/demo\/m1: remote: quota exceeded$/);
});

test("an answer that is no JSON is named by its first line, without a credential", async (t) => {
  const { commands } = await import("../support/runtime.mjs");
  const { confirmStop, showRun } = await import("../../workflows/src/runs/runs.mjs");
  const { startedSessions } = await import("../../workflows/src/engine/executions.mjs");
  t.after(() => { commands.on = null; });
  commands.on = (file) => file === "t3" ? `warning: ${SECRETS.NPM_TOKEN} is old\n{}` : undefined;
  for (const call of [() => showRun("one"), () => confirmStop("one"), () => startedSessions("one")])
    await assert.rejects(call().run(), /^Error: t3 (?:workflow|thread) show answered with something else than JSON: warning: \[secret\] is old$/);
});
