// A program gone on with in a new T3: no run, no store, and of its repository only what was pushed. GitHub alone says
// where it stands (lib/program-told.mjs, `resumeOf` of lib/program-resume.mjs): `node lib/program-told.test.mjs`.
import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { after, test } from "node:test";
import { promisify } from "node:util";
import { basePair } from "../../workflows/src/program/bases.mjs";
import { projectCommand, records } from "../support/runtime.mjs";

const tmp = mkdtempSync(join(tmpdir(), "program-told-"));
process.env.HOME = join(tmp, "home");
const { execFile, execFileSync } = childProcess;
const ISSUE = "https://github.com/o/shop/issues/1";
let milestones, comments, duringClosure;
let maps = 0, homes = 0, parentReads = 0, queries = 0;
// Observe both the CLI helper's promise calls and the workflow shell's callback calls.
const execAsync = promisify(execFile);
childProcess.execFile = (file, args, options, done) => {
  if (projectCommand(file, args)) {
    if (args[0] === "ls-tree" && args.at(-1) === "epic.json") maps++;
    if (file === "sh" && args.at(-3) === "checkout") homes++;
    return done ? execFile(file, args, options, done) : execAsync(file, args, options);
  }
  assert.equal(file, "gh");
  queries++;
  if (args.some((a) => a.includes("comments(first:"))) {
    const issue = args.find((a) => a.startsWith("url=")).slice(4);
    if (issue === ISSUE) parentReads++;
    else duringClosure?.();
    const all = comments[issue] ?? [];
    const first = issue === ISSUE && !args.includes("cursor=next");
    const nodes = issue !== ISSUE ? all : first ? all.slice(0, 1) : all.slice(1);
    const pageInfo = { hasNextPage: first, endCursor: first ? "next" : null };
    return done(null, JSON.stringify({ data: { resource: { comments: { pageInfo, nodes } } } }), "");
  }
  const query = args.join(" ");
  assert.equal(query.match(/subIssues\(first:/g).length, 1);
  const nodes = milestones.map((m) => query.includes("comments(last: 1)")
    ? { ...m, comments: { nodes: comments[m.url]?.slice(-1) ?? [] } } : m);
  return done(null, JSON.stringify({ data: { resource: { subIssues: { nodes } } } }), "");
};
childProcess.execFile[promisify.custom] = childProcess.execFile;
syncBuiltinESMExports();
T3.runs = () => Effect.succeed([]);
const { setupOf } = await import("../../workflows/src/program/places.mjs");
const { resumeOf } = await import("../../workflows/src/program/resume.mjs");
const { closureError, closureMark, settledAt } = await import("../../workflows/src/program/told.mjs");

const git = (cwd, ...args) => execFileSync("git", ["-c", "core.hooksPath=/dev/null", "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
const ours = (body, viewerDidAuthor = true) => ({ body, viewerDidAuthor });
const milestone = (n, state = "CLOSED", stateReason = "COMPLETED") => ({ viewerDidAuthor: true, url: `${ISSUE}${n}`, title: `Milestone ${n}: a step`, body: `The task.\n\n<!-- t3 program aaaa m${n} -->`, state, stateReason });

// Another machine built the program and an epic of its second milestone, and pushed both.
const [origin, old, root] = ["origin", "old", "shop"].map((name) => join(tmp, "o", name));
git(tmp, "init", "-q", "--bare", "-b", "main", origin);
git(tmp, "clone", "-q", origin, old);
writeFileSync(join(old, "t3.json"), '{"scripts":[{"name":"ci","command":"true"}]}');
git(old, "add", "t3.json");
git(old, "commit", "-qm", "start");
git(old, "push", "-q", "origin", "HEAD:main");
for (const branch of ["program/aaaa", "epic/e2"]) {
  git(old, "switch", "-qc", branch);
  git(old, "commit", "-qm", branch, "--allow-empty");
  git(old, "push", "-q", "origin", branch);
}
git(tmp, "clone", "-q", "--single-branch", "-b", "main", origin, root);
const goesOn = () => resumeOf("aaaa", "program/aaaa", root, undefined, ISSUE, [], "resume").run();
// GitHub: the first milestone, merged with a part of it left, beside the issue of a passer-by.
milestones = [milestone(1), { ...milestone(99), viewerDidAuthor: false }];
const accepted = [{ repo: "root", head: git(origin, "rev-parse", "program/aaaa") }];
const proofOf = (fell, rest) => closureMark("aaaa", "m1", "merge", fell, accepted, rest);
const branch = "program/aaaa";
const start = git(origin, "rev-parse", "main");
const bases = (path) => ours(`<!-- t3 program aaaa bases ${basePair("root", { head: start, path })} -->`);
comments = {
  [`${ISSUE}1`]: [
    ours("Merged into `program/aaaa`:\n\n- `root` at " + git(origin, "rev-parse", "program/aaaa") + "\n\nnot done: the loops passed; its stand showed the task not done\n\nThe owner said: go on\n\n🧩 **Built in part.** Left for a later milestone:\n\nthe cart\n\n" + proofOf(true, "the cart")),
    ours("Dropped\n\n" + closureMark("aaaa", "m1", "drop", false, [], null), false),
  ],
  [ISSUE]: [bases("."), ours("## Milestone 1 merged\n\nIt sells.\n\n<details>tokens</details>\n\n<!-- t3 program aaaa m1 report -->")],
};
records.set("program/aaaa/m1", "merged"); // T3's store is not asked
const prepare = (resume) => setupOf(root, "program/aaaa", undefined, "resume", resume, ISSUE).run();
after(() => {
  childProcess.execFile = execFile;
  syncBuiltinESMExports();
  rmSync(tmp, { recursive: true, force: true });
});

test("conflicting starting records, an origin on a sibling history and one that moves during the recovery each stop the recovery", async () => {
  // A valid gate on a sibling history is no proof of this merge. A failed
  // recovery must allow a retry after origin alone has been repaired.
  comments[ISSUE].push(bases("../other"));
  await assert.rejects(goesOn(), /conflicting starting records/);
  comments[ISSUE].pop();
  git(old, "switch", "-qc", "sibling", start);
  git(old, "commit", "--allow-empty", "-qm", "other");
  git(old, "push", "-q", "origin", "sibling");
  git(origin, "update-ref", "refs/heads/" + branch, "sibling");
  await assert.rejects(goesOn(), /must be reachable/);
  assert.equal(git(root, "branch", "--list", branch), "");
  git(root, "branch", branch, start);
  await assert.rejects(goesOn(), /must be reachable/);
  assert.equal(git(root, "rev-parse", branch), start);
  git(origin, "update-ref", "refs/heads/" + branch, accepted[0].head);
  duringClosure = () => git(origin, "update-ref", "refs/heads/" + branch, "sibling");
  await assert.rejects(goesOn(), /origin.*changed during recovery/);
  assert.equal(git(root, "rev-parse", branch), start);
  duringClosure = undefined;
});

test("once the origin is repaired, the merged milestone is followed by the next one, which hears what became of it; a word of a passer-by is none", async () => {
  git(origin, "update-ref", "refs/heads/" + branch, accepted[0].head);
  const next = await goesOn();
  assert.deepEqual([next.milestone, next.attempt, next.before], [2, 1, { issue: `${ISSUE}1`, rest: "the cart" }]);
  assert.match(next.report, /^Milestone 1: a step: merged\.[^]*issues\/11[^]*The owner said: go on[^]*the cart[^]*It sells\.$/);
  assert.equal(git(root, "rev-parse", "program/aaaa"), git(origin, "rev-parse", "program/aaaa"));
});

test("how a milestone fell and what it left come from its last closing record, which a long rest shortens and never loses", async () => {
  parentReads = 0;
  assert.equal((await settledAt(root, ISSUE, "aaaa", 1).run()).fell, true);
  assert.equal(parentReads, 0);
  const rest = "remaining\n<details>open</details>\nwork";
  comments[`${ISSUE}1`].push(ours("The owner said: go on\nnot checked: QA blocked\n\n" + proofOf(false, rest)));
  const verdict = await settledAt(root, ISSUE, "aaaa", 1).run();
  assert.equal(verdict.fell, false);
  assert.equal((await goesOn()).before.rest, rest);
  comments[`${ISSUE}1`].pop();
  const { marked } = await import("../../workflows/src/github/github.mjs");
  const long = "я".repeat(18_000);
  const proofLong = proofOf(false, long);
  const closed = marked("Merged. " + long, proofLong);
  assert.ok(closed.length <= 65_536 && closed.endsWith(proofLong));
  assert.match(closed, /text shortened/);
  comments[`${ISSUE}1`].push(ours(closed));
  assert.equal((await goesOn()).before.rest, long);
  comments[`${ISSUE}1`].pop();
  const waited = { key: "aaaa/m1/qa2" };
  assert.equal(closureError(waited, ["root"], long), null);
  assert.match(closureError(waited, ["root"], long + long), /Shorten rest/);
  assert.match(closureError(waited, Array.from({ length: 800 }, (_, i) => `api-${i}`), ""), /exceeds/);
  // A missing predecessor cannot count as a green stand.
  await assert.rejects(settledAt(root, ISSUE, "aaaa", 2).run(), /Cannot verify the verdict of milestone 2/);
});

test("a milestone that is open is planned again, with the work that was pushed and after the attempts GitHub knows", async () => {
  milestones[1] = milestone(2, "OPEN", null);
  comments[`${ISSUE}2`] = [
    ours("<!-- t3 epic e1 plan -->"), ours("<!-- t3 program aaaa m2.2 again -->"),
    ours("<!-- t3 program aaaa m2.99 again -->\n\n<!-- t3 epic e2 plan -->"),
    ours("<!-- t3 epic ee plan -->\n\n<!-- t3 program aaaa m2.2 stand-1 -->"),
    ours("> <!-- t3 program aaaa m2.50 again -->"),
  ];
  maps = homes = parentReads = 0;
  const again = await goesOn();
  assert.deepEqual([maps, homes, parentReads], [1, 0, 2]);
  comments[ISSUE].push(bases("../other"));
  await assert.rejects(prepare(again), /conflicting starting records/);
  assert.equal(parentReads, 4);
  comments[ISSUE].pop();
  assert.deepEqual([again.milestone, again.attempt, again.again.ticket, again.again.epic], [2, 3, `${ISSUE}2`, "e2"]);
  assert.match((await prepare(again)).left.repos.root, /the branch `epic\/e2`: 1 commits/);
  assert.deepEqual([maps, homes], [1, 1]);
  assert.match(again.report, /T3 no longer holds the run[^]*## The milestone before it\n\nMilestone 1/);
});

test("a checkout of that program that is away stops the recovery until it is back, and one that changed during it until the program is read again", async () => {
  const tree = join(tmp, "home/.t3/worktrees", basename(root), "program-aaaa");
  renameSync(tree, tree + ".away");
  const fresh = await goesOn();
  await assert.rejects(prepare(fresh), /program-aaaa.*git worktree repair/);
  renameSync(tree + ".away", tree);
  const relocated = join(tmp, "o", "relocated");
  git(root, "worktree", "move", tree, relocated);
  renameSync(relocated, relocated + ".away");
  await assert.rejects(prepare(fresh), /relocated.*git worktree repair/);
  renameSync(relocated + ".away", relocated);
  git(root, "worktree", "remove", relocated);
  assert.equal(fresh.milestone, 2);
  const { worktree } = await prepare(fresh);
  git(worktree, "commit", "-qm", "new local work", "--allow-empty");
  await assert.rejects(prepare(fresh), /root changed during recovery/);
  assert.equal((await prepare(await goesOn())).worktree, worktree);
  assert.equal(git(join(tmp, "home/.t3/worktrees", basename(root), "program-aaaa"), "rev-parse", "--abbrev-ref", "HEAD"), "program/aaaa");
});

test("a milestone dropped or closed by hand is settled and fell on no stand, and a gap or an unproven closing in the history stops the program", async () => {
  milestones[1] = milestone(2, "CLOSED", "NOT_PLANNED");
  assert.deepEqual(await settledAt(root, ISSUE, "aaaa", 2).run(), { fell: false });
  assert.match((await goesOn()).report, /Milestone 2: a step: dropped.*\n\n\(closed by hand\)$/);

  assert.equal((await goesOn()).milestone, 3);
  milestones[1] = milestone(2);
  await assert.rejects(goesOn(), /Cannot verify.*milestone 2/);
  milestones[1] = milestone(3);
  await assert.rejects(goesOn(), /Incomplete milestone history/);
  milestones.length = 1;
  const [proof] = comments[`${ISSUE}1`];
  proof.lastEditedAt = "later";
  await assert.rejects(goesOn(), /Cannot verify.*milestone 1/);
  delete proof.lastEditedAt;
  proof.body = closureMark("aaaa", "m1", "merge", true, [...accepted, ...accepted], null);
  await assert.rejects(goesOn(), /Cannot verify.*milestone 1/);
});

test("the whole history costs one query of the sub-issues, and one more only when the last comment is no closing record", async () => {
  milestones = Array.from({ length: 100 }, (_, i) => milestone(i + 1));
  for (const [i, { url }] of milestones.entries()) comments[url] = [ours(closureMark("aaaa", `m${i + 1}`, "merge", false, accepted, null))];
  const count = async () => {
    queries = parentReads = 0;
    assert.equal((await goesOn()).milestone, milestones.length + 1);
    return queries - parentReads;
  };
  assert.equal(await count(), 1);
  milestones.length = 1;
  const last = comments[milestones.at(-1).url];
  for (const other of [ours(last[0].body, false), { ...last[0], lastEditedAt: "later" }, ours("A later comment")]) {
    last.push(other);
    assert.equal(await count(), 2);
    last.pop();
  }
  last[0].body = closureMark("aaaa", "m1", "merge", false, [{ repo: "root", head: git(origin, "rev-parse", "sibling") }], null);
  await assert.rejects(goesOn(), /must be reachable/);
});

test("no answer of the remote is no word that it has no work", async () => {
  git(root, "remote", "set-url", "origin", join(tmp, "gone"));
  await assert.rejects(resumeOf("bbbb", "program/bbbb", root, undefined, ISSUE, [], "resume").run(), /git ls-remote/);
});
