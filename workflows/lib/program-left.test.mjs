// What a stopped milestone leaves for the run that goes on (lib/program-left.mjs, `home` of lib/program-places.mjs), on
// a git repository, without T3: `node lib/program-left.test.mjs`.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// The few pieces of Effect the two modules run on: an effect is a function that gives a promise.
const effect = (run) => ({ run, *[Symbol.iterator]() { return yield this; } });
const drive = async (body) => {
  const it = body();
  let next = it.next();
  while (!next.done) next = await next.value.run().then((v) => it.next(v), (e) => it.throw(e));
  return next.value;
};
globalThis.Effect = {
  gen: (body) => effect(() => drive(body)),
  promise: (run) => effect(run),
  succeed: (value) => effect(async () => value),
  fail: (error) => effect(async () => { throw error; }),
  flatMap: (one, next) => effect(async () => next(await one.run()).run()),
  map: (one, f) => effect(async () => f(await one.run())),
};
globalThis.Option = { getOrNull: (value) => value };
globalThis.Schema = new Proxy(function () {}, { get: () => Schema, apply: () => Schema });
const loops = [];
globalThis.T3 = {
  runs: ({ keyPrefix }) => Effect.succeed(loops.filter((r) => r.key.startsWith(keyPrefix))),
  store: { entry: (key) => ({ get: Effect.succeed(loops.find((r) => key.endsWith(r.id))?.kept ?? null) }) },
};
const { leftOf } = await import("./program-left.mjs");
const { home } = await import("./program-places.mjs");

const root = mkdtempSync(join(tmpdir(), "program-left-"));
const git = (...args) => execFileSync("git", ["-c", "core.hooksPath=/dev/null", ...args], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
const commit = (text) => (writeFileSync(join(root, "f"), text), git("add", "-A"), git("commit", "-qm", text));
try {
  git("init", "-q", "-b", "program/p");
  git("config", "user.email", "t@example.com");
  git("config", "user.name", "t");
  commit("merged");
  const places = { root };
  const [one, two] = [{ id: "11111111aaaa" }, { id: "22222222bbbb" }];
  const left = () => leftOf(places, "program/p", [two, one]).run();
  assert.equal(await left(), null);
  // A loop that changed nothing and was reviewed leaves its review.
  loops.push({ id: "loop0", key: `${one.id}/build/root`, kept: { history: ["### Round 1, review: 6/10, revise\nnothing was built"] } });
  assert.match(await left(), /left no change in a repository[^]*6\/10/);
  loops.pop();

  // The first attempt: a commit, then a session stopped in the middle of a merge with a conflict.
  git("switch", "-qc", "epic/11111111");
  commit("one");
  git("switch", "-q", "program/p");
  commit("roadmap");
  git("switch", "-q", "epic/11111111");
  assert.throws(() => git("merge", "program/p"));
  writeFileSync(join(root, "untracked"), "work");
  await home(root, "program/p").run();
  assert.equal(git("status", "--porcelain"), "");
  loops.push({ id: "loop1", key: `${one.id}/build/root`, kept: { history: ["### Round 1, coder: done\nold", "### Round 1, review: 8/10, revise\nfix it"] } });

  // The second, stopped before it took anything over: the first one's work is still named, with its stash.
  git("switch", "-qc", "epic/22222222");
  git("switch", "-q", "program/p");
  const stash = git("stash", "list", "--format=%H");
  const told = await left();
  assert.match(told, /`epic\/11111111`: 1 commits/);
  assert.ok(told.includes(`stash \`${stash}\``));
  assert.ok(!told.includes("`epic/22222222`"));
  assert.ok(told.includes("8/10") && !told.includes("coder: done"));
  assert.match(git("stash", "show", "--name-only", stash), /untracked/);

  // Once the second holds the first, with a commit of the owner, it alone is named.
  git("switch", "-q", "epic/22222222");
  git("merge", "-q", "-X", "ours", "epic/11111111");
  commit("the owner's");
  git("switch", "-q", "program/p");
  const held = await left();
  assert.match(held, /the branch `epic\/22222222`: 3 commits/);
  assert.ok(!held.includes("the branch `epic/11111111`"));
  assert.equal(readFileSync(join(root, "f"), "utf8"), "roadmap");

  // An attempt a review loop built, in a root that is the only repository: its branch is named after its key, and it
  // is its own loop.
  const three = { id: "loop3", workflow: "review-loop", key: "p/m1.3/qa1", kept: { history: ["### Round 2, review: 7/10, revise\nmore"] } };
  loops.push(three);
  git("switch", "-qc", "milestone/p-m1-3");
  commit("three");
  git("switch", "-q", "program/p");
  const mixed = await leftOf(places, "program/p", [three, two, one]).run();
  assert.match(mixed, /the branch `milestone\/p-m1-3`: 1 commits/);
  assert.ok(mixed.includes("7/10") && !mixed.includes("8/10"));
} finally {
  rmSync(root, { recursive: true, force: true });
}
console.log("ok");
