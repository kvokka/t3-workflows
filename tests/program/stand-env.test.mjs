import assert from "node:assert/strict";
import { after, test } from "node:test";
import { commands } from "../support/runtime.mjs";
import { sandbox } from "../support/repos.mjs";

process.env.SERVER_ONLY = "server";
const { repo, cleanup } = sandbox("stand-env");
after(cleanup);
const cwd = repo("root");
const stand = { cwd, env: { GITHUB_TOKEN: "stand-test-value" } };
commands.on = (_file, args) => {
  assert.ok(!args.some((arg) => arg.includes(stand.env.GITHUB_TOKEN)));
};
const { onStand } = await import("../../workflows/src/engine/shell.mjs");
const command = 'test -n "$GITHUB_TOKEN" && test -z "${SERVER_ONLY+x}" && exit 3';

test("a command on a stand has the stand's variables and none of the server's, and neither its arguments nor its output show the token", async () => {
  const { code, out, stdout } = await onStand(stand, command).run();
  assert.equal(code, 3);
  assert.equal(stdout, "");
  assert.ok(!out.includes(stand.env.GITHUB_TOKEN));
  assert.ok(!out.includes(command));
});
