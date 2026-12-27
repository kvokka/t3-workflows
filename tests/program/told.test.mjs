// A program gone on with in a new T3: no run, no store, and of its repository only what was pushed. GitHub alone says
// where it stands, and only by the unedited records signed with the key of the settings whose commits are on origin.
import assert from "node:assert/strict";
import { existsSync, readFileSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { fakeGitHub } from "../support/github.mjs";
import { signedBody, signedIssue } from "../support/records.mjs";
import { GATE, sandbox } from "../support/repos.mjs";
import { commands, git, records } from "../support/runtime.mjs";

const { basePair } = await import("../../workflows/src/program/bases.mjs");
const { setupOf } = await import("../../workflows/src/program/places.mjs");
const { resumeOf } = await import("../../workflows/src/program/resume.mjs");
const { settledAt } = await import("../../workflows/src/program/told.mjs");
const { marked } = await import("../../workflows/src/github/gh.mjs");
const { closureError, closureMark } = await import("../../workflows/src/github/record.mjs");

const ISSUE = "https://github.com/o/shop/issues/1";
const at = (n) => `${ISSUE}${n}`; // the issue of milestone `n`
const branch = "program/aaaa";
const identity = "/keys/ours";
const folders = [];
after(() => folders.forEach((cleanup) => cleanup()));
T3.runs = () => Effect.succeed([]);

// Another machine built the program and an epic of its second milestone, and pushed both; this one has a clone of main.
// On GitHub the first milestone is merged with a part of it left, beside the issue of a passer-by. `accepted` are its
// commits, `goesOn()` what a run finds here, and `asked` the calls to GitHub, those for the program's comments apart.
const moved = () => {
  records.clear();
  const { dir, repo, cleanup } = sandbox("program-told");
  folders.push(cleanup);
  const old = repo("old", { files: { "t3.json": GATE }, origin: true });
  const origin = `${old}.git`;
  const start = git(old, "rev-parse", "HEAD");
  for (const name of [branch, "epic/e2"]) {
    git(old, "switch", "-qc", name);
    git(old, "commit", "-qm", name, "--allow-empty");
    git(old, "push", "-q", "origin", name);
  }
  const project = join(dir, "o", "shop");
  git(dir, "clone", "-q", "--single-branch", "-b", "main", origin, project);
  const accepted = [{ repo: "platform", head: git(origin, "rev-parse", branch) }];
  const hub = fakeGitHub("https://github.com/o/shop");
  hub.issue(ISSUE);
  const s = {
    dir, old, origin, project, start, accepted, hub, asked: { history: 0, comments: 0 }, duringClosure: undefined,
    // `own`: a run made it. Else somebody gave an issue the same text. `n`: the number of the milestone, `url` its issue.
    milestone: (n, state = "CLOSED", stateReason = "COMPLETED", { own = true, url = at(n) } = {}) => {
      const body = `The task.\n\n<!-- t3 program aaaa m${n} -->`;
      return hub.issue(url, { viewerDidAuthor: true, forged: true, parent: ISSUE, title: `Milestone ${n}: a step`,
        body: own ? signedIssue(identity, url, body) : body, state, stateReason });
    },
    // `own`: what a run of the program wrote there. Else somebody wrote the same words without the key.
    say: (url, body, own = true) => hub.comment(url, own ? signedBody(identity, url, body, hub.written.length) : body, { forged: true }),
    unsay: (url) => hub.issues.get(url).comments.pop(),
    bases: (path) => `<!-- t3 program aaaa bases ${basePair("platform", { head: start, path })} -->`,
    proof: (n, fell, rest, heads = accepted) => closureMark("aaaa", `m${n}`, "merge", fell, heads, rest),
    goesOn: () => resumeOf("aaaa", branch, project, undefined, ISSUE, [], "resume", { identity }).run(),
    prepare: (resumed) => setupOf(project, branch, undefined, "resume", resumed, ISSUE, { identity }).run(),
    pushOther: () => {
      git(old, "switch", "-qc", "sibling", start);
      git(old, "commit", "--allow-empty", "-qm", "other");
      git(old, "push", "-q", "origin", "sibling");
    },
    onOrigin: (commit) => git(origin, "update-ref", "refs/heads/" + branch, commit),
  };
  // The comments of the program's issue take two pages.
  hub.on = (args, go) => {
    const reads = args.some((a) => a.includes("comments(first: 100, after:"));
    if (!reads || !args.includes(`url=${ISSUE}`)) {
      s.asked.history++;
      if (reads) s.duringClosure?.();
      return go();
    }
    s.asked.comments++;
    const { resource } = go().data;
    const first = !args.includes("cursor=next");
    const nodes = first ? resource.comments.nodes.slice(0, 1) : resource.comments.nodes.slice(1);
    return { data: { resource: { ...resource, comments: { nodes, pageInfo: { hasNextPage: first, endCursor: first ? "next" : null } } } } };
  };
  s.milestone(1);
  hub.issue(at(99), { parent: ISSUE, title: "Milestone 99", body: "<!-- t3 program aaaa m99 -->", state: "CLOSED", stateReason: "COMPLETED" });
  s.say(ISSUE, s.bases("."));
  s.say(ISSUE, "## Milestone 1 merged: Export\n\nIt sells.\n\n<details>tokens</details>\n\n<!-- t3 program aaaa m1 report -->");
  s.say(at(1), `Merged into \`${branch}\`:\n\n- \`platform\` at ${accepted[0].head}\n\nnot done: the loops passed; its stand showed the task not done\n\n` +
    `The owner said: go on\n\n🧩 **Built in part.** Left for a later milestone:\n\nthe cart\n\n${s.proof(1, true, "the cart")}`);
  s.say(at(1), "Dropped\n\n" + closureMark("aaaa", "m1", "drop", false, [], null), false);
  return s;
};

test("conflicting starting records, an origin on a sibling history and one that moves during the recovery each stop it, and leave the local branch", async () => {
  const s = moved();
  s.say(ISSUE, s.bases("../other"));
  await assert.rejects(s.goesOn(), /conflicting starting records/);
  s.unsay(ISSUE);
  // A valid gate on a sibling history is no proof of this merge. A failed recovery must allow a retry after origin
  // alone has been repaired.
  s.pushOther();
  s.onOrigin("sibling");
  await assert.rejects(s.goesOn(), /must be reachable/);
  assert.equal(git(s.project, "branch", "--list", branch), "");
  git(s.project, "branch", branch, s.start);
  await assert.rejects(s.goesOn(), /must be reachable/);
  assert.equal(git(s.project, "rev-parse", branch), s.start);
  s.onOrigin(s.accepted[0].head);
  s.duringClosure = () => s.onOrigin("sibling");
  await assert.rejects(s.goesOn(), /origin.*changed during recovery/);
  assert.equal(git(s.project, "rev-parse", branch), s.start);
  s.onOrigin(s.accepted[0].head);
  // A person can commit to the branch here at that time as well.
  const mine = git(s.project, "commit-tree", `${s.start}^{tree}`, "-p", s.start, "-m", "mine");
  s.duringClosure = () => git(s.project, "update-ref", `refs/heads/${branch}`, mine);
  await assert.rejects(s.goesOn(), /update-ref/);
  assert.equal(git(s.project, "rev-parse", branch), mine);
  s.duringClosure = undefined;
  git(s.project, "update-ref", `refs/heads/${branch}`, s.start);
  assert.equal((await s.goesOn()).milestone, 2);
});

test("a merged milestone is followed by the next one, which hears what became of it from the workflow's own words alone", async () => {
  const s = moved();
  // Whoever may sort the issues can rename this one.
  s.hub.issues.get(at(1)).title = "Milestone 1: PRIVATE words of a passer-by";
  const next = await s.goesOn();
  assert.deepEqual([next.milestone, next.attempt, next.before], [2, 1, { issue: at(1), rest: "the cart" }]);
  assert.match(next.report, /^Milestone 1: merged\.[^]*issues\/11[^]*The owner said: go on[^]*the cart[^]*Milestone 1 merged: Export\n\nIt sells\.$/);
  assert.doesNotMatch(next.report, /PRIVATE|Dropped/);
  // A session must not read the issue, where a passer-by has "dropped" the milestone. The run gives it the records.
  assert.match(next.report, /Read that file and no comments of the issue/);
  const written = readFileSync(/in `(.*\/brief-\S+\.md)`/.exec(next.report)[1], "utf8");
  assert.match(written, new RegExp(`^# ${at(1)}\n\nMerged into`));
  assert.doesNotMatch(written, /PRIVATE|Dropped|<!-- t3/);
  assert.equal(git(s.project, "rev-parse", branch), git(s.origin, "rev-parse", branch));
});

test("a milestone counts by proof: people may write around its hidden lines, a copy of it is none, and one nobody can prove stops the program", async () => {
  const s = moved();
  s.hub.issues.get(at(1)).body = `Looks good.\n${s.hub.issues.get(at(1)).body}\n\nThe owner: thanks.`;
  assert.equal((await s.goesOn()).milestone, 2);
  // The same account copies the milestone, text and signature.
  const copy = s.milestone(1, "OPEN", null, { url: at(8) });
  copy.body = s.hub.issues.get(at(1)).body;
  assert.equal((await s.goesOn()).milestone, 2);
  // An invented one would have the program skip a milestone, or plan one again that is merged.
  for (const [state, reason] of [["CLOSED", "NOT_PLANNED"], ["OPEN", null]]) {
    s.milestone(2, state, reason, { own: false, url: at(9) });
    await assert.rejects(s.goesOn(), new RegExp(`${at(9)} says it is milestone 2 of the program aaaa, and this T3 server cannot prove that a run made it`));
  }
  s.hub.issues.delete(at(9));
  assert.equal((await s.goesOn()).milestone, 2);
});

test("how a milestone fell and what it left come from its last closing record, which a long rest shortens and never loses", async () => {
  const s = moved();
  const settled = (n) => settledAt(s.project, ISSUE, "aaaa", n, identity).run();
  assert.equal((await settled(1)).fell, true);
  assert.equal(s.asked.comments, 0);
  const rest = "remaining\n<details>open</details>\nwork";
  s.say(at(1), "The owner said: go on\nnot checked: QA blocked\n\n" + s.proof(1, false, rest));
  assert.equal((await settled(1)).fell, false);
  assert.equal((await s.goesOn()).before.rest, rest);
  const long = "я".repeat(18_000);
  const proof = s.proof(1, false, long);
  const closed = marked("Merged. " + long, proof);
  assert.ok(closed.length <= 65_536 && closed.endsWith(proof));
  assert.match(closed, /text shortened/);
  s.say(at(1), closed);
  assert.equal((await s.goesOn()).before.rest, long);
  // A missing predecessor cannot count as a green stand.
  await assert.rejects(settled(2), /Cannot verify the verdict of milestone 2/);
});

test("an epic hears before it builds that what it leaves for later is too long for the closing record", () => {
  const parent = { key: "aaaa/m1/qa2" };
  const long = "я".repeat(18_000);
  assert.equal(closureError(parent, ["platform"], long), null);
  assert.match(closureError(parent, ["platform"], long + long), /Shorten rest/);
  assert.match(closureError(parent, Array.from({ length: 800 }, (_, i) => `api-${i}`), ""), /exceeds/);
});

test("a milestone that is open is planned again, with the work that was pushed and after the attempts GitHub knows", async () => {
  const s = moved();
  s.milestone(2, "OPEN", null);
  for (const body of [
    "<!-- t3 epic e1 plan -->", "<!-- t3 program aaaa m2.2 again -->",
    "<!-- t3 program aaaa m2.99 again -->\n\n<!-- t3 epic e2 plan -->",
    "<!-- t3 epic ee plan -->\n\n<!-- t3 program aaaa m2.2 stand-1 -->",
    "> <!-- t3 program aaaa m2.50 again -->",
  ]) s.say(at(2), body);
  // The map is read once, and only the setup touches a checkout.
  const trace = process.env.GIT_TRACE = join(s.dir, "trace");
  const maps = () => existsSync(trace) ? readFileSync(trace, "utf8").match(/ls-tree .*platform\.toml/g)?.length ?? 0 : 0;
  let homes = 0;
  commands.on = (file, args) => { if (file === "sh" && args.at(-6) === "checkout") homes++; };
  try {
    const again = await s.goesOn();
    assert.deepEqual([maps(), homes, s.asked.comments], [1, 0, 2]);
    assert.deepEqual([again.milestone, again.attempt, again.again.ticket, again.again.epic], [2, 3, at(2), "e2"]);
    assert.match(again.report, /T3 no longer holds the run[^]*## The milestone before it\n\nMilestone 1/);
    s.say(ISSUE, s.bases("../other"));
    await assert.rejects(s.prepare(again), /conflicting starting records/);
    s.unsay(ISSUE);
    assert.match((await s.prepare(again)).left.repos.platform, /the branch `epic\/e2`: 1 commits/);
    assert.deepEqual([maps(), homes], [1, 1]);
  } finally {
    delete process.env.GIT_TRACE;
    commands.on = null;
  }
});

test("a checkout of the program that is away stops the setup until it is back, and one that somebody committed to until it is back as it was or the program is read again", async () => {
  const s = moved();
  const tree = join(s.dir, ".t3/worktrees/shop/program-aaaa");
  assert.equal((await s.prepare(await s.goesOn())).worktree, tree);
  const fresh = await s.goesOn();
  renameSync(tree, tree + ".away");
  await assert.rejects(s.prepare(fresh), /Missing worktree \S+program-aaaa\. Put it back there\. If it is gone for good, run git -C/);
  renameSync(tree + ".away", tree);
  const relocated = join(s.dir, "o", "relocated");
  git(s.project, "worktree", "move", tree, relocated);
  await assert.rejects(s.prepare(fresh), /relocated has program\/aaaa, and the run works on it in \S+program-aaaa\. Move that worktree there/);
  renameSync(relocated, relocated + ".away");
  await assert.rejects(s.prepare(fresh), /Missing worktree \S+relocated\. Put it back there/);
  renameSync(relocated + ".away", relocated);
  git(s.project, "worktree", "remove", relocated);
  assert.equal((await s.prepare(fresh)).worktree, tree);
  git(tree, "commit", "-qm", "new local work", "--allow-empty");
  await assert.rejects(s.prepare(fresh), /program\/aaaa in \S+ moved from \w+ to \w+ while the run prepared/);
  assert.equal((await s.prepare(await s.goesOn())).worktree, tree);
  assert.equal(git(tree, "branch", "--show-current"), branch);
});

test("a milestone dropped or closed by hand is settled and fell on no stand", async () => {
  const s = moved();
  s.milestone(2, "CLOSED", "NOT_PLANNED");
  assert.deepEqual(await settledAt(s.project, ISSUE, "aaaa", 2, identity).run(), { fell: false });
  const next = await s.goesOn();
  assert.equal(next.milestone, 3);
  assert.match(next.report, /^Milestone 2: dropped[^]*\n\n\(closed by hand\)$/);
});

test("a gap in the history, a closing without a record, an edited record and one that proves nothing each stop the program", async () => {
  const s = moved();
  s.milestone(2);
  await assert.rejects(s.goesOn(), /Cannot verify.*milestone 2/);
  s.hub.issues.delete(at(2));
  s.milestone(3);
  await assert.rejects(s.goesOn(), /Incomplete milestone history/);
  s.hub.issues.delete(at(3));
  const [proof] = s.hub.issues.get(at(1)).comments;
  proof.lastEditedAt = "later";
  await assert.rejects(s.goesOn(), /Cannot verify.*milestone 1/);
  proof.lastEditedAt = null;
  const sign = (body) => { proof.body = signedBody(identity, at(1), body); };
  sign(s.proof(1, true, null, [...s.accepted, ...s.accepted]));
  await assert.rejects(s.goesOn(), /Cannot verify.*milestone 1/);
  s.pushOther();
  sign(s.proof(1, false, null, [{ repo: "platform", head: git(s.origin, "rev-parse", "sibling") }]));
  await assert.rejects(s.goesOn(), /must be reachable/);
  // The commits are the right ones. Only the signature tells that no run wrote this.
  proof.body = s.proof(1, false, null);
  await assert.rejects(s.goesOn(), /Cannot verify.*milestone 1/);
});

test("the whole history costs a query of the sub-issues and one for the report, and one for each page of a milestone with over 100 comments", async () => {
  const s = moved();
  const count = async (settled) => {
    s.asked.history = 0;
    assert.equal((await s.goesOn()).milestone, settled + 1);
    return s.asked.history;
  };
  s.hub.issues.delete(at(99));
  for (let n = 2; n <= 100; n++) {
    s.milestone(n);
    s.say(at(n), s.proof(n, false, null));
  }
  assert.equal(await count(100), 2);
  for (let n = 0; n < 100; n++) s.hub.comment(at(7), "A question", { viewerDidAuthor: false });
  assert.equal(await count(100), 4);
});

test("no answer of the remote is no word that it has no work", async () => {
  const s = moved();
  rmSync(s.origin, { recursive: true });
  await assert.rejects(resumeOf("bbbb", "program/bbbb", s.project, undefined, ISSUE, [], "resume").run(), /git ls-remote/);
});
