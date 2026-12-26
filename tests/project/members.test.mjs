// What a program asks of Engineering Principles before the architect plans: every repository of the product, each at the
// state its sessions would find.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fakeGitHub } from "../support/github.mjs";
import { GATE, mapOf, sandbox } from "../support/repos.mjs";
import { commands, fakeAgent, git, records, refused } from "../support/runtime.mjs";

Object.assign(T3, { stop: (reason) => Effect.fail(new Error(reason)), runs: () => Effect.succeed([]) });
const { endExecution } = await import("../../workflows/src/engine/executions.mjs");
const { default: program } = await import("../../workflows/program.mjs");

// A program over the platform `shop` and `members`. `refuses(repo, preset)` says why the plugin takes no such session, and
// `session(name)` how one ends.
const plan = async (t, members, refuses, session = () => ({ outcome: "failed", reason: "no session" })) => {
  records.clear();
  endExecution("parent"); // a run of its own
  const { repo, cleanup } = sandbox("members");
  t.after(cleanup);
  const map = members.length ? { "engineering/platform.toml": mapOf(...members) } : {};
  const shop = repo("shop", { files: { "t3.json": GATE, ...map }, origin: true });
  for (const name of members)
    repo(name, { files: { "t3.json": GATE, ".engineering-principles.toml": 'platform = "o/shop"\nplatformPath = "../shop"\n' }, origin: true });
  const hub = fakeGitHub("https://github.com/o/shop");
  hub.issue("https://github.com/o/shop/issues/1", { title: "Shop" });
  const asked = [], sessions = [];
  commands.on = (file, args) => {
    if (file === "claude") return [{ id: "engineering-principles@o", enabled: true, installPath: "/plugin" }];
    if (file !== "python3") return;
    const [, , , folder, , preset, , refs] = args;
    const name = git(folder, "remote", "get-url", "origin").split("/").at(-1).replace(".git", "");
    asked.push([name, preset, git(folder, "branch", "--show-current"), refs && readFileSync(refs, "utf8").split("\n").length - 2]);
    const why = refuses(name, preset);
    return why ? refused(why) : { interfaceVersion: 1, split: [] };
  };
  t.after(() => { commands.on = null; });
  T3.agent = fakeAgent((name) => (sessions.push(name), session(name)));
  T3.ask = () => Effect.succeed({ value: { choice: "stop" } });
  const input = { project: shop, issue: "https://github.com/o/shop/issues/1", goal: "Sell" };
  const reason = await program.body(input, { id: "parent" }).run().then(() => "", ({ message }) => message);
  return { asked, sessions, reason, hub };
};

test("a member whose laws no session can get ends a program before its architect starts", async (t) => {
  const { asked, reason, sessions, hub } = await plan(t, ["api", "web"], (repo, preset) => repo === "web" && preset === "utility" && "unknown key platfrom");
  assert.match(reason, /refuses a session with the preset utility in .*web.*: unknown key platfrom/);
  assert.deepEqual(sessions, []);
  // The revision file of each names the two others.
  assert.deepEqual(asked, ["shop", "api", "web"].flatMap((name) => ["coder", "utility"].map((preset) => [name, preset, "program/parent", 2])));
  assert.doesNotMatch(JSON.stringify(hub.written.map(({ body }) => body)), /platfrom/);
});

test("a program whose laws hold goes on to its architect, also without another repository", async (t) => {
  const { asked, sessions } = await plan(t, [], () => null);
  assert.deepEqual(sessions, ["milestone-1"]);
  // For all roles at the start, and again before the session.
  assert.deepEqual(asked, ["coder", "utility", "coder"].map((preset) => ["shop", preset, "program/parent", undefined]));
});

test("the architect of a milestone mends in its own thread what the plugin would refuse to any session after it", async (t) => {
  let broken = false;
  const { asked, sessions } = await plan(t, [], (_, preset) => broken && preset === "utility" && "Expected a nonempty list of tags", (name) => {
    broken = name === "milestone-1";
    return broken ? { outcome: "done", value: { done: false, title: "Shop", task: "Sell.", note: "" } } : { outcome: "failed", reason: "no session" };
  });
  assert.deepEqual(sessions.slice(0, 2), ["milestone-1", "milestone-1/laws-fix"]);
  // At the start, before the session, and after each of its two turns.
  const presets = asked.map(([, preset]) => preset);
  assert.deepEqual(presets.slice(0, 7), ["coder", "utility", "coder", "coder", "utility", "coder", "utility"]);
});
