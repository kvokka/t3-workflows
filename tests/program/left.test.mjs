// What a stopped milestone leaves for the run that goes on (lib/program-left.mjs, `home` of lib/program-places.mjs), on
// a git repository, without T3: `node lib/program-left.test.mjs`.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { records } from "../support/runtime.mjs";
import { sandbox } from "../support/repos.mjs";

const loops = [];
T3.runs = ({ keyPrefix }) => Effect.succeed(loops.filter((r) => r.key.startsWith(keyPrefix)));
const { keptKey } = await import("../../workflows/src/loop/continue.mjs");
const { leftOf } = await import("../../workflows/src/program/left.mjs");
const { begunFor } = await import("../../workflows/src/sessions/brief.mjs");
const { home } = await import("../../workflows/src/program/places.mjs");

const { dir: tmp, repo, cleanup } = sandbox("program-left");
after(cleanup);
const root = repo("store", { branch: "program/p", files: { f: "merged" } });
const git = (...args) => execFileSync("git", ["-c", "core.hooksPath=/dev/null", ...args], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
const commit = (text) => (writeFileSync(join(root, "f"), text), git("add", "-A"), git("commit", "-qm", text));
git("config", "status.showUntrackedFiles", "no");
const places = { root };
const kept = { worktree: root, branch: "program/p", base: git("rev-parse", "HEAD"), common: join(root, ".git"),
  task: "build", feedback: "", gaps: [], answers: [], evidence: [], round: 1 };
const [one, two] = [{ id: "11111111aaaa" }, { id: "22222222bbbb" }];
const three = { id: "loop3", workflow: "review-loop", key: "p/m1.3/qa1" };
const name = "milestone/p-m1-3";
const left = async (attempts = [two, one]) => {
  const found = await leftOf(places, "program/p", attempts, "resume", "setup").run();
  return found && begunFor(found);
};

test("no attempt leaves nothing, and a loop that changed nothing and was reviewed leaves its review", async () => {
  assert.equal(await left(), null);
  // A loop that changed nothing and was reviewed leaves its review.
  loops.push({ id: "loop0", key: `${one.id}/build/root` });
  records.set(keptKey("loop0"), { ...kept, history: ["### Round 1, review: 6/10, revise\nnothing was built"] });
  assert.match(await left(), /left no change in a repository[^]*6\/10/);
  loops.pop();
});

test("a first attempt stopped in the middle of a merge with a conflict keeps its checkout as it is", async () => {
  git("switch", "-qc", "epic/11111111");
  commit("one");
  git("switch", "-q", "program/p");
  commit("roadmap");
  git("switch", "-q", "epic/11111111");
  assert.throws(() => git("merge", "program/p"));
  writeFileSync(join(root, "untracked"), "work");
  const conflicts = git("ls-files", "--unmerged");
  const conflict = readFileSync(join(root, "f"), "utf8");
  await assert.rejects(home(root, "program/p", ["epic/11111111"]).run(), /Resolve.*conflict/);
  assert.equal(git("ls-files", "--unmerged"), conflicts);
  assert.equal(readFileSync(join(root, "f"), "utf8"), conflict);
  assert.equal(git("branch", "--show-current"), "epic/11111111");
  assert.equal(git("stash", "list"), "");
});

test("its staged and unstaged edits go to a stash that restores them, named with its branch to a second attempt that took nothing over", async () => {
  // An unstaged edit undoes the staged change. The worktree alone looks like HEAD.
  git("merge", "--abort");
  writeFileSync(join(root, "f"), "staged");
  git("add", "f");
  writeFileSync(join(root, "f"), "one");
  assert.equal(git("status", "--porcelain"), "MM f");
  await home(root, "program/p", ["epic/11111111"]).run();
  assert.equal(git("status", "--porcelain", "-uall"), "");
  loops.push({ id: "loop1", key: `${one.id}/build/root` });
  records.set(keptKey("loop1"), { ...kept, history: ["### Round 1, coder: done\nold", "### Round 1, review: 8/10, revise\nfix it"] });

  // The second, stopped before it took anything over: the first one's work is still named, with its stash.
  git("switch", "-qc", "epic/22222222");
  git("switch", "-q", "program/p");
  const stash = git("stash", "list", "--format=%H");
  const told = await left();
  assert.match(told, /`epic\/11111111`: 1 commits/);
  assert.ok(told.includes(`stash \`${stash}\``));
  assert.ok(!told.includes("`epic/22222222`"));
  assert.ok(told.includes("8/10") && !told.includes("coder: done"));
  const restored = join(tmp, "o", "restored");
  git("worktree", "add", "--detach", restored, "epic/11111111");
  git("-C", restored, "stash", "apply", "--index", stash);
  assert.equal(git("-C", restored, "show", ":f"), "staged");
  assert.equal(readFileSync(join(restored, "f"), "utf8"), "one");
  assert.equal(readFileSync(join(restored, "untracked"), "utf8"), "work");
  assert.equal(git("-C", restored, "status", "--porcelain", "-uall"), "MM f\n?? untracked");
});

test("once the second attempt holds the first, with a commit of the owner, it alone is named", async () => {
  git("switch", "-q", "epic/22222222");
  git("merge", "-q", "-X", "ours", "epic/11111111");
  commit("the owner's");
  git("switch", "-q", "program/p");
  const held = await left();
  assert.match(held, /the branch `epic\/22222222`: 3 commits/);
  assert.ok(!held.includes("the branch `epic/11111111`"));
  assert.equal(readFileSync(join(root, "f"), "utf8"), "roadmap");
});

test("a third attempt a review loop built in a root that is the only repository is named by its key, with its own review", async () => {
  loops.push(three);
  records.set(keptKey(three.id), { ...kept, history: ["### Round 2, review: 7/10, revise\nmore"] });
  git("switch", "-qc", "milestone/p-m1-3");
  commit("three");
  git("switch", "-q", "program/p");
  const mixed = await left([three, two, one]);
  assert.match(mixed, /the branch `milestone\/p-m1-3`: 1 commits/);
  assert.ok(mixed.includes("7/10") && !mixed.includes("8/10"));
});

test("a continuation of that loop inherits the earlier answer once, and a later attempt cut before its first report adds its own", async () => {
  const resumed = { ...three, id: "follow", key: "p/m1.3/qa2" };
  const later = { ...three, id: "later", key: "p/m1.4" };
  const earlier = "Use the existing file";
  records.get(keptKey(three.id)).answers = [earlier];
  records.set(keptKey(resumed.id), { ...kept, answers: [earlier, "Write CSV"], history: [
    "### Round 2, review: 7/10\n" + "x".repeat(7000) + "last blocker", "### Round 3, coder: blocked\nready for the format",
  ] });
  records.set(keptKey(later.id), { ...kept, answers: ["Use UTF-8"], history: [] });
  const handoff = await left([later, resumed, three]);
  assert.match(handoff, /7\/10.*last blocker.*ready for the format.*Use the existing file.*Write CSV.*Use UTF-8/s);
  assert.equal(handoff.split(earlier).length, 2);
  for (const { id } of [later, resumed, three]) assert.ok(handoff.includes(keptKey(id)));
});

test("a commit of that branch only on origin is named without moving the local branch, and both tips once they diverged", async () => {
  git("init", "--bare", "-q", join(root, ".git", "mirror"));
  git("remote", "add", "origin", join(root, ".git", "mirror"));
  git("push", "origin", name);
  const previous = git("rev-parse", name);
  const remote = git("-C", ".git/mirror", "-c", "user.name=t", "-c", "user.email=t@example.org",
    "commit-tree", `${previous}^{tree}`, "-p", previous, "-m", "test: remote owner edit");
  git("-C", ".git/mirror", "update-ref", `refs/heads/${name}`, remote, previous);
  git("branch", "-f", name, "program/p");
  const local = git("rev-parse", name);
  const report = () => left([three]);
  assert.ok((await report()).includes(remote));
  assert.equal(git("rev-parse", name), local);
  git("switch", name);
  commit("another attempt");
  const divergent = await report();
  assert.match(divergent, /diverged/);
  for (const sha of [remote, git("rev-parse", name)]) assert.ok(divergent.includes(sha));
});

test("going home from that branch refuses a branch it does not know and shelves the untracked file, never the ignored one", async () => {
  writeFileSync(join(root, ".git/info/exclude"), "ignored\n");
  writeFileSync(join(root, "ignored"), "local state");
  writeFileSync(join(root, "new"), "unfinished");
  await assert.rejects(home(root, "program/p", ["epic/unrelated"]).run(), /Unexpected branch/);
  assert.equal(readFileSync(join(root, "new"), "utf8"), "unfinished");
  await home(root, "program/p", [name]).run();
  assert.equal(git("stash", "show", "--include-untracked", "--name-only"), "new");
  assert.equal(readFileSync(join(root, "ignored"), "utf8"), "local state");
  assert.equal(git("status", "--porcelain", "-uall"), "");
});
