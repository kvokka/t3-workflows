import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { syncBuiltinESMExports } from "node:module";
import { mock } from "node:test";
import "./test-runtime.mjs";

process.env.SERVER_ONLY = "server";
const tmp = mkdtempSync(join(tmpdir(), "stand-env-"));
process.on("exit", () => rmSync(tmp, { recursive: true, force: true }));
const cwd = join(tmp, "o", "root");
mkdirSync(cwd, { recursive: true });
const stand = { cwd, env: { GITHUB_TOKEN: "stand-test-value" } };
const execFile = childProcess.execFile;
mock.method(childProcess, "execFile", (file, args, ...rest) => {
  assert.ok(!args.some((arg) => arg.includes(stand.env.GITHUB_TOKEN)));
  return execFile(file, args, ...rest);
});
syncBuiltinESMExports();
const { onStand } = await import("./shell.mjs");
const command = 'test -n "$GITHUB_TOKEN" && test -z "${SERVER_ONLY+x}" && exit 3';
const { code, out, stdout } = await onStand(stand, command).run();
assert.equal(code, 3);
assert.equal(stdout, "");
assert.ok(!out.includes(stand.env.GITHUB_TOKEN));
assert.ok(!out.includes(command));
