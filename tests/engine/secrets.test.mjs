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
});

test("a value of a few characters is no secret, so a text keeps its words", async () => {
  process.env.CI_KEY = "disk";
  try {
    assert.match((await exec(loud, ["1"], shop).run()).out, /the disk is full/);
  } finally {
    delete process.env.CI_KEY;
  }
});
