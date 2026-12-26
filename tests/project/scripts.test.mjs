// The commands a project gives the workflows in its t3.json, read as data.
import assert from "node:assert/strict";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { sandbox } from "../support/repos.mjs";
import { git } from "../support/runtime.mjs";

const { checkGates, gateIn, scriptsIn } = await import("../../workflows/src/project/scripts.mjs");
const ci = { name: "ci", command: "make check" };
const project = (t, source) => {
  const { repo, cleanup } = sandbox("scripts");
  t.after(cleanup);
  const path = repo("shop", { files: source === undefined ? {} : { "t3.json": typeof source === "string" ? source : JSON.stringify(source) } });
  const write = (value) => writeFileSync(join(path, "t3.json"), typeof value === "string" ? value : JSON.stringify(value));
  return { path, write, head: git(path, "rev-parse", "HEAD") };
};

test("the full CI is the script `ci` of the commit, whatever the working file says, or of the working file when no commit is named", async (t) => {
  const { head, path, write } = project(t, { scripts: [ci, { name: "stack-up", command: "up" }, { name: "stack-down", command: "down" }] });
  write({ scripts: [{ ...ci, command: "true" }] });
  assert.equal(await gateIn(path, head), "make check");
  assert.deepEqual((await scriptsIn(path, head)).map((s) => s.name), ["ci", "stack-up", "stack-down"]);
  assert.equal(await gateIn(path), "true");
});

test("a gate that must be the committed one is refused while the working file differs, is gone or was never committed", async (t) => {
  const { head, path, write } = project(t, { scripts: [ci] });
  const differs = /Working files differ from .*t3\.json/;
  assert.equal(await gateIn(path, head, true), "make check");
  write(`${JSON.stringify({ scripts: [ci] })}\r\n`);
  await assert.rejects(gateIn(path, head, true), differs, "a line more");
  git(path, "commit", "-qam", "a last line");
  write(`${JSON.stringify({ scripts: [ci] })}\n`);
  assert.equal(await gateIn(path, git(path, "rev-parse", "HEAD"), true), "make check");
  write({ scripts: [{ ...ci, command: "true" }] });
  await assert.rejects(gateIn(path, head, true), differs);
  rmSync(join(path, "t3.json"));
  await assert.rejects(gateIn(path, head, true), differs);
  git(path, "rm", "-q", "--cached", "t3.json");
  writeFileSync(join(path, ".git/info/exclude"), "t3.json\n");
  git(path, "commit", "-qm", "no gate");
  write({ scripts: [ci] });
  assert.equal(git(path, "status", "--porcelain"), "");
  await assert.rejects(gateIn(path, git(path, "rev-parse", "HEAD"), true), differs);
});

test("a project without t3.json or without the script has no gate, and the error names the project and the commit", async (t) => {
  const { head, path } = project(t);
  assert.deepEqual(await scriptsIn(path, head), []);
  await assert.rejects(gateIn(path, head), /shop\/t3\.json has no script named ci/);
  await assert.rejects(checkGates({ api: { path, base: head } }), (error) => error.message.startsWith(`api at ${head}: `) && /no script named ci/.test(error.message));
});

test("a t3.json that cannot be taken as it reads is refused", async (t) => {
  const { path, write } = project(t);
  const scripts = (...list) => ({ scripts: list });
  for (const [source, message] of [
    ["{", /t3\.json: /],
    ["[]", /must be a JSON object/],
    [{ scripts: {} }, /scripts must be an array/],
    ['{"scripts":[],"scripts":[{"name":"ci","command":"true"}]}', /duplicate key "scripts"/],
    ['{"scripts":[{"name":"ci","command":"make","\\u0063ommand":"true"}]}', /duplicate key "command"/],
    [scripts({ command: "true" }), /needs a name and a nonblank command \(unnamed\)/],
    [scripts({ name: "ci", command: " " }), /needs a name and a nonblank command \(ci\)/],
    [scripts({ name: "ci ", command: "true" }), /needs a name/],
    [scripts(null), /needs a name/],
    [scripts(ci, { ...ci, command: "true" }), /duplicate script ci/],
    [scripts({ name: "setup", command: "npm ci", runOnWorktreeCreate: "yes" }), /runOnWorktreeCreate must be boolean/],
    [scripts({ ...ci, runOnWorktreeCreate: true }), /ci cannot run on worktree creation/],
    [scripts({ name: "stack-up", command: "up" }), /stack-up and stack-down must be defined together/],
  ]) {
    write(source);
    await assert.rejects(scriptsIn(path), message, JSON.stringify(source));
  }
});

test("a command may hold braces, quotes and what looks like a key", async (t) => {
  const command = `jq '{"name": .a, "name": .b}' "x" } {`;
  const { head, path } = project(t, { name: "shop", scripts: [{ ...ci, command }] });
  assert.equal(await gateIn(path, head), command);
});
