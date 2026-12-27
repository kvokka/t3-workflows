// How a program ends where GitHub or a repository changed meanwhile: what it tells after an outage, and what a run that goes on with it publishes
// or asks a person for.
import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { branch, cleanup, placeOf, product, run } from "../support/program.mjs";
import { beforeStep, commands, fakeStart, git, records, refused } from "../support/runtime.mjs";

after(cleanup);
const { default: program } = await import("../../workflows/program.mjs");
const commit = (path, file, text = "text") => {
  writeFileSync(join(path, file), text);
  git(path, "add", file);
  git(path, "commit", "-qm", `docs: ${file}`);
  return git(path, "rev-parse", "HEAD");
};
// The run of the owner that goes on with the program of an ended one.
const next = async (p, more) => {
  if (!p.next) await program.onEnd(p.input, { ...run, outcome: "failed" }).run();
  if (!p.next) p.history.journal.clear();
  p.next = { id: "next5678" };
  return p.play({ milestones: 1, program: run.id, ...more }, p.next);
};
const DONE = "the goal is reached";

// A program whose first plan says that its goal is reached, with the roadmap as evidence. GitHub takes no comment about the end until `heal()`.
// `go()`: what the run says as it pauses or ends. `reads`: what each planning session got.
const reached = async () => {
  const p = product();
  const { on } = p.hub;
  let down = true;
  p.hub.on = (args, go) => down && args[1] === "comment" && args.join(" ").includes(DONE) ? refused("HTTP 503") : on(args, go);
  p.reads = [];
  T3.agent = p.history.agent((name, { brief }) => {
    if (name.startsWith("completion")) return { outcome: "done", value: { gaps: [] } };
    p.reads.push(brief);
    if (name === "milestone-1") p.head = commit(placeOf(p), "ROADMAP.md");
    else p.more?.();
    return { outcome: "done", value: { done: true, note: "Export complete", coverage: [{ criterion: "Export", repo: "platform", file: "ROADMAP.md", line: 1 }] } };
  });
  p.go = () => p.play().then(({ note }) => note.split("\n")[0], ({ message }) => message);
  p.heal = () => { down = false; };
  p.told = () => p.said().filter((body) => body.includes(DONE)).length;
  assert.match(await p.go(), /HTTP 503/);
  [p.pull] = p.hub.pulls;
  assert.deepEqual([p.pull.isDraft, p.pull.headRefOid, p.told()], [false, p.head, 0]);
  return p;
};

test("an instruction after an outage has the goal looked at again, and the program tells its end once that holds", async () => {
  const p = await reached();
  p.hub.comment(p.issue, "Keep CSV.", { author: { login: "owner" }, viewerDidAuthor: false });
  p.heal();
  assert.equal(await p.go(), "Export complete");
  assert.match(p.reads[1], /Keep CSV/);
  assert.deepEqual([p.reads.length, p.pull.isDraft, p.told()], [2, false, 1]);
});

test("an instruction that comes while the word of the end waits for GitHub is read before the program tells its end, and gets its receipt after a fault", async () => {
  const p = await reached();
  p.heal();
  const { on } = p.hub;
  const down = new Set(["comment", "receipt"]);
  p.hub.on = (args, go) => {
    const line = args.join(" ");
    const call = args[1] === "comment" && line.includes(DONE) ? "comment" : line.includes("addReaction") ? "receipt" : "";
    if (!down.delete(call)) return on(args, go);
    if (call === "comment") p.asked = p.hub.comment(p.issue, "Keep CSV.", { author: { login: "owner" }, viewerDidAuthor: false });
    return refused("HTTP 503");
  };
  assert.equal(await p.go(), "Export complete");
  assert.match(p.reads[1], /Keep CSV/);
  assert.deepEqual([p.reads.length, p.told(), down.size], [2, 1, 0]);
  assert.ok(p.asked.reactionGroups.some(({ content, viewerHasReacted }) => content === "EYES" && viewerHasReacted));
});

for (const [what, change, says, undo] of [
  ["its pull request has another commit", (p) => { p.pull.headRefOid = "b".repeat(40); }, /must be ready or merged from this repository's program\/abcd1234 at/, (p) => { p.pull.headRefOid = p.head; }],
  ["somebody merged its pull request into another branch", (p) => Object.assign(p.pull, { state: "MERGED", baseRefName: "release" }), /must be ready or merged .* into its default branch/, (p) => Object.assign(p.pull, { state: "OPEN", baseRefName: "main" })],
  ["somebody took its pull request back to draft", (p) => { p.pull.isDraft = true; }, /must be ready or merged/, (p) => { p.pull.isDraft = false; }],
  ["its branch has another commit", (p) => commit(placeOf(p), "later"), /reviewed \w+, but program\/abcd1234 now points at \w+\. Move that branch back, then resume the run/, (p) => git(placeOf(p), "reset", "-q", "--hard", p.head)],
  ["its history has another milestone", (p) => p.hub.issue(`${p.hub.url}/issues/90`, { parent: p.issue, viewerDidAuthor: true, title: "Milestone 1", body: "Task\n\n<!-- t3 program abcd1234 m1 -->" }), /Incomplete milestone history/, (p) => p.hub.issues.delete(`${p.hub.url}/issues/90`)],
]) test(`a program that could not tell its end tells nothing once ${what}, and goes on when that is as before`, async () => {
  const p = await reached();
  change(p);
  p.heal();
  assert.match(await p.go(), says);
  assert.equal(p.told(), 0);
  undo(p);
  assert.equal(await p.go(), "Export complete");
  assert.deepEqual([p.reads.length, p.told()], [1, 1]);
});

test("a program that could not tell its end tells it once a person has merged the pull request", async () => {
  const p = await reached();
  Object.assign(p.pull, { state: "MERGED" });
  p.heal();
  assert.equal(await p.go(), "Export complete");
  assert.equal(p.told(), 1);
});

test("an instruction beside a pull request that a person has merged gets another planning turn, and its work a new pull request", async () => {
  const p = await reached();
  p.pull.state = "MERGED";
  p.more = () => commit(placeOf(p), "ROADMAP.md", "csv");
  p.hub.comment(p.issue, "Add CSV to the roadmap.", { author: { login: "owner" }, viewerDidAuthor: false });
  p.heal();
  assert.equal(await p.go(), "Export complete");
  assert.match(p.reads[1], /Add CSV/);
  assert.deepEqual(p.hub.pulls.map(({ state, isDraft }) => [state, isDraft]), [["MERGED", false], ["OPEN", false]]);
  assert.equal(p.told(), 1);
});

test("a claim that the goal is reached publishes nothing where its evidence or the reviewer of the goal says no", async () => {
  for (const line of [4, 1]) {
    const p = product();
    T3.agent = p.history.agent((name) => {
      if (name.startsWith("completion")) return { outcome: "done", value: { gaps: ["CSV"] } };
      commit(placeOf(p), "ROADMAP.md", name);
      return { outcome: "done", value: { done: true, note: "Export complete", coverage: [{ criterion: "Export", repo: "platform", file: "ROADMAP.md", line }] } };
    });
    await assert.rejects(p.play(), line === 4 ? /The workflow refused this plan\. No evidence at platform\/ROADMAP\.md:4/ : /completion review found unfinished work/);
    assert.equal(git(p.origin, "branch", "--list", branch), "");
  }
});

test("a run that goes on publishes no commit that the run before refused, and leaves on origin what that one had accepted", async () => {
  for (const accepted of [false, true]) {
    const p = product();
    let good = "";
    T3.agent = p.history.agent((name) => {
      if (accepted && name === "milestone-1") good = commit(placeOf(p), "ROADMAP.md");
      else commit(placeOf(p), `code-${name}.js`);
      return { outcome: "done", value: { done: false, title: "Export", task: "Export", note: "", ...(good && name === "milestone-1" && { title: undefined, task: undefined, question: "CSV?" }) } };
    });
    T3.ask = () => Effect.succeed({ value: { choice: "answer", reason: "Yes." } });
    const origin = () => git(p.origin, "branch", "--list", branch) && git(p.origin, "rev-parse", branch);
    await assert.rejects(p.play({ milestones: 1 }), /The workflow refused this plan/);
    assert.equal(origin(), good);
    await program.onEnd(p.input, { ...run, outcome: "failed" }).run();
    T3.agent = p.history.agent(() => ({ outcome: "done", value: { done: false, title: "Export", task: "Export", note: "" } }));
    await assert.rejects(next(p), /The workflow refused this plan/);
    assert.equal(origin(), good, `${accepted}`);
    assert.equal(p.said().at(-1).includes(`${p.hub.url}/pull/`), accepted);
  }
});

for (const ignored of [true, false]) test(`a run that goes on waits for a person who has a file in the way of the program's branch on origin, by the advice of its error (${ignored ? "ignored" : "visible"})`, async () => {
  const p = product();
  T3.ask = () => Effect.succeed({ value: { choice: "stop" } });
  await assert.rejects(p.play({ milestones: 1, approvePlan: true }), /the owner ended the program at the plan of milestone 1/);
  const at = placeOf(p), elsewhere = join(at, "../../../../elsewhere");
  rmSync(elsewhere, { recursive: true, force: true });
  writeFileSync(join(p.project, ".git/info/exclude"), ignored ? "notes\n" : "");
  writeFileSync(join(at, "notes"), "mine");
  git(p.project, "push", "-q", "origin", branch);
  git(p.project, "clone", "-q", "-b", branch, p.origin, elsewhere);
  const tip = commit(elsewhere, "notes", "theirs");
  git(elsewhere, "push", "-q", "origin", branch);
  const asked = [];
  T3.ask = (name) => Effect.sync(() => { asked.push(name); return { value: { choice: "stop" } }; });
  for (let i = 0; i < 2; i++) await assert.rejects(next(p), ignored ? /Git would write over notes in \S+, and has no copy of it\. Move it away, then resume the run/
    : /found program\/abcd1234 at \w+ with 1 uncommitted paths\. Move your work away, then run t3 workflow resume next5678/);
  assert.ok(!p.said().some((body) => body.includes("The program cannot go on")));
  rmSync(join(at, "notes"));
  await assert.rejects(next(p), /./);
  assert.equal(git(at, "rev-parse", "HEAD"), tip);
});

test("a program that goes on after it had reached its goal takes its pull request back to draft before any more work goes there", async () => {
  const p = await reached();
  p.heal();
  assert.equal(await p.go(), "Export complete");
  assert.equal(p.pull.isDraft, false);
  T3.agent = p.history.agent(() => {
    commit(placeOf(p), "ROADMAP.md", "CSV");
    p.pull.isDraft = false; // a person makes it ready again meanwhile
    return { outcome: "done", value: { done: false, title: "CSV", task: "Export CSV", note: "CSV comes next." } };
  });
  let there;
  T3.start = fakeStart(() => {
    there = [p.pull.isDraft, git(`${p.project}.git`, "show", `${branch}:ROADMAP.md`)];
    throw new Error("cut");
  });
  await assert.rejects(next(p), /cut/);
  assert.deepEqual(there, [true, "CSV"]);
});

test("a milestone that is merged after somebody made the pull request ready gets there once that is a draft again", async () => {
  const p = product();
  T3.agent = p.history.agent(() => (commit(placeOf(p), "ROADMAP.md"), { outcome: "done", value: { done: false, title: "Export", task: "Export", note: "Export comes next." } }));
  T3.ask = () => Effect.succeed({ value: { choice: "approve" } });
  const { start } = T3;
  T3.start = (...args) => {
    [p.pull] = p.hub.pulls;
    p.pull.isDraft = false;
    return start(...args);
  };
  let there;
  const { on } = p.hub;
  p.hub.on = (args, go) => {
    if (args[1] === "close") there = p.pull.isDraft;
    return on(args, go);
  };
  await assert.rejects(p.play({ milestones: 1, approvePlan: true }), /limit of milestones/);
  assert.equal(there, true);
});

test("each push of a program that goes out again finds its pull request as a draft, though somebody made it ready while GitHub was away", async () => {
  const p = product();
  T3.agent = p.history.agent(() => (commit(placeOf(p), "ROADMAP.md"), { outcome: "done", value: { done: false, title: "Export", task: "Export", note: "Export comes next." } }));
  T3.ask = () => Effect.succeed({ value: { choice: "approve" } });
  const { on } = commands, seen = [];
  let away = false;
  commands.on = (file, args, ...rest) => {
    if (file !== "git" || args[0] !== "push" || args.includes("--dry-run") || !p.hub.pulls.length) return on(file, args, ...rest);
    [p.pull] = p.hub.pulls;
    seen.push(p.pull.isDraft);
    away = !away;
    if (!away) return on(file, args, ...rest);
    p.pull.isDraft = false;
    return refused("remote: HTTP 503: Service Unavailable");
  };
  await assert.rejects(p.play({ milestones: 1, approvePlan: true }), /limit of milestones/);
  assert.ok(seen.length >= 4 && seen.every(Boolean), JSON.stringify(seen)); // the plan and the milestone, twice each
  assert.equal(p.pull.isDraft, true);
});

test("the last work of a program that goes on gets to a pull request that somebody made ready meanwhile once that is a draft again", async () => {
  const p = await reached();
  p.heal();
  assert.equal(await p.go(), "Export complete");
  T3.agent = p.history.agent((name) => {
    if (name.startsWith("completion")) return p.pull.isDraft = false, { outcome: "done", value: { gaps: [] } };
    commit(placeOf(p), "ROADMAP.md", "CSV");
    return { outcome: "done", value: { done: true, note: "CSV complete", coverage: [{ criterion: "CSV", repo: "platform", file: "ROADMAP.md", line: 1 }] } };
  });
  const { on } = commands, seen = [];
  commands.on = (file, args, ...rest) => {
    if (file !== "git" || args[0] !== "push" || args.includes("--dry-run")) return on(file, args, ...rest);
    if (seen.push(p.pull.isDraft) > 1) return on(file, args, ...rest);
    p.pull.isDraft = false; // once more, while the run waits for the push
    return refused("the hook declined");
  };
  const { on: answers } = p.hub;
  p.hub.on = (...call) => { p.pull.headRefOid = git(p.origin, "rev-parse", branch); return answers(...call); };
  await assert.rejects(next(p), /declined/);
  await next(p);
  assert.deepEqual([seen, p.pull.isDraft], [[true, true], false]);
});

test("a program that goes on starts no session for a goal whose file its branch lacks, and changes no pull request", async () => {
  const p = await reached();
  p.heal();
  assert.equal(await p.go(), "Export complete");
  mkdirSync(join(p.project, "docs"));
  T3.agent = p.history.agent(() => assert.fail("a session"));
  for (const goal of ["docs/goal.md", "PRD.md"]) {
    commit(p.project, goal, "Export CSV");
    p.next = undefined;
    await assert.rejects(next(p, { goal }), new RegExp(`${goal}, the goal of the program, is no file at \\w{40}\\. Commit it first`));
    assert.equal(p.pull.isDraft, false);
  }
});

test("an architect that stops after it moved the goal publishes none of that, and the next run starts no session before the goal is back", async () => {
  const p = product();
  mkdirSync(join(p.project, "engineering"));
  commit(p.project, "engineering/goal.md", "Export CSV");
  p.input.goal = "engineering/goal.md";
  T3.agent = p.history.agent(() => {
    git(placeOf(p), "mv", "engineering/goal.md", "engineering/scope.md");
    git(placeOf(p), "commit", "-qm", "docs: move the goal");
    return { outcome: "done", value: { done: false, title: "", task: "", note: "", stop: "The goal has moved." } };
  });
  await assert.rejects(p.play({ milestones: 1 }), /The goal has moved/);
  const files = () => git(p.origin, "branch", "--list", branch) && git(p.origin, "ls-tree", "-r", "--name-only", branch);
  assert.doesNotMatch(files(), /scope/);
  T3.agent = p.history.agent(() => assert.fail("a session"));
  await assert.rejects(next(p), /engineering\/goal\.md, the goal of the program, is no file at/);
  assert.doesNotMatch(files(), /scope/);
});

test("a question about the plan of a program that goes on after its goal comes once its pull request is a draft, which closes the issue no more", async () => {
  for (const [value, more] of [[{ title: "", task: "", question: "Which column?" }, {}], [{}, { approvePlan: true }]]) {
    const p = await reached();
    p.heal();
    assert.equal(await p.go(), "Export complete");
    p.pull.body = `Mine\n\nCloses ${p.issue}.`; // as where the program has opened its issue itself
    T3.agent = p.history.agent(() => {
      commit(placeOf(p), "ROADMAP.md", "CSV");
      return { outcome: "done", value: { done: false, title: "CSV", task: "Export CSV", note: "", ...value } };
    });
    const seen = [];
    T3.ask = () => Effect.sync(() => (seen.push(p.pull.isDraft, p.pull.body.includes("Closes "), git(`${p.project}.git`, "show", `${branch}:ROADMAP.md`)), { value: { choice: "stop" } }));
    // GitHub makes the draft and fails before the text of it.
    const { on } = p.hub;
    let cut = false;
    p.hub.on = (args, go) => args[1] === "edit" && !cut ? (cut = true, refused("no answer")) : on(args, go);
    await assert.rejects(next(p, more), /no answer/);
    assert.ok(p.pull.isDraft);
    await assert.rejects(next(p, more), /owner/);
    assert.deepEqual(seen, [true, false, "CSV"]);
  }
});

test("an architect without the file of the goal can ask for it, and stop the program", async () => {
  for (const [value, says] of [[{ title: "", task: "", question: "Which goal?" }, /owner ended/], [{ title: "", task: "", stop: "The owner asked for a stop." }, /The owner asked for a stop/]]) {
    const p = product();
    p.input.goal = "PRD.md";
    commit(p.project, "PRD.md");
    git(p.project, "rm", "-q", "PRD.md"), git(p.project, "commit", "-qm", "docs: end"); // as after an earlier goal
    let turns = 0, asked = 0;
    T3.agent = p.history.agent(() => (turns++ || commit(placeOf(p), "ROADMAP.md"), { outcome: "done", value: { done: false, note: "", ...value } }));
    T3.ask = () => Effect.sync(() => (asked++, { value: { choice: "stop" } }));
    await assert.rejects(p.play({ milestones: 1, program: run.id }), says);
    assert.deepEqual([turns, asked, git(p.origin, "branch", "--list", branch)], [1, value.question ? 1 : 0, ""]); // and only a goal that is there goes to origin
  }
});

test("a plan whose push GitHub refuses, or that has no roadmap, is told without a link to one that nobody can see", async () => {
  for (const [file, refuses] of [["ROADMAP.md", true], ["GLOSSARY.md", false]]) {
    const p = product();
    mkdirSync(join(`${p.project}.git`, "hooks"), { recursive: true });
    if (refuses) writeFileSync(join(`${p.project}.git`, "hooks/pre-receive"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    T3.agent = p.history.agent(() => {
      commit(placeOf(p), file, "CSV");
      return { outcome: "done", value: { done: false, title: "CSV", task: "Export CSV", note: "CSV comes next." } };
    });
    T3.start = fakeStart(() => { throw new Error("cut"); });
    await assert.rejects(p.play({ milestones: 1 }), /cut/);
    const plan = p.said().find((body) => body.includes("planned: CSV"));
    assert.equal(plan.includes("Roadmap unavailable"), refuses);
    assert.doesNotMatch(plan, /blob\/program/);
  }
});

test("a program without a word of a goal starts no session and writes nothing", async () => {
  for (const [goal, says] of [["", /The program has no goal/], [" \n", /The program has no goal/], ["PRD.md", /PRD\.md, the goal of the program, has no text/],
    ["./docs/goal.md", /docs\/goal\.md, the goal of the program, is no file at \w{40}\. Commit it first/], ["The goal", /The goal, the goal of the program, is no file at/],
    ["./GOAL", /GOAL, the goal of the program, is no file at/], ["./docs/My goal.md", /My goal\.md, the goal of the program, is no file at/]]) {
    const p = product();
    writeFileSync(join(p.project, "The goal"), "Export");
    writeFileSync(join(p.project, "PRD.md"), " \n");
    git(p.project, "add", "PRD.md");
    git(p.project, "commit", "-qm", "docs: goal");
    T3.agent = p.history.agent(() => assert.fail("a session"));
    p.input.goal = goal;
    await assert.rejects(p.play({ milestones: 1 }), says);
    assert.equal(p.said().filter((body) => !body.includes("cannot go on")).length, 0);
  }
});

test("a goal in words can name files, tools and addresses", async () => {
  for (const goal of ["Read/write support for Node.js", "CI/CD instructions in README.md", "./gradlew test should pass on Java 21", "Do what docs/goal.md says", "https://example.org/goal.html"]) {
    const p = product();
    p.input.goal = goal;
    await assert.rejects(p.play({ milestones: 1 }), /limit of milestones/, goal);
  }
});

test("a program tells no plan whose push it held back since somebody had closed the issue, and does once it is open again", async () => {
  const p = product();
  T3.agent = p.history.agent(() => {
    commit(placeOf(p), "ROADMAP.md", "CSV");
    return { outcome: "done", value: { done: false, title: "CSV", task: "Export CSV", note: "CSV comes next." } };
  });
  T3.start = fakeStart(() => { throw new Error("cut"); });
  const planned = () => p.said().filter((body) => body.includes("planned: CSV")).length;
  let done = false;
  beforeStep("gh-push-plan-1", () => { if (!done) p.hub.issues.get(p.issue).state = "CLOSED"; done = true; });
  await assert.rejects(p.play({ milestones: 1 }), /Somebody closed/);
  assert.equal(planned(), 0);
  p.hub.reopen(p.issue);
  await assert.rejects(p.play({ milestones: 1 }), /cut/);
  assert.deepEqual([planned(), git(`${p.project}.git`, "show", `${branch}:ROADMAP.md`)], [1, "CSV"]);
});

test("a plan that moves the goal's own file goes back to the architect, and no build gets it", async () => {
  const p = product();
  const goal = "engineering/goal.md";
  mkdirSync(join(p.project, "engineering"), { recursive: true });
  writeFileSync(join(p.project, goal), "# Export");
  git(p.project, "add", goal);
  git(p.project, "commit", "-qm", "docs: goal");
  p.input.goal = goal;
  const briefs = [];
  T3.agent = p.history.agent((name, { brief }) => {
    briefs.push(brief);
    if (briefs.length === 1) git(placeOf(p), "mv", goal, "engineering/aim.md"), git(placeOf(p), "commit", "-qm", "docs: move");
    else git(placeOf(p), "revert", "--no-edit", "HEAD");
    return { outcome: "done", value: { done: false, title: "CSV", task: "Export CSV", note: "" } };
  });
  T3.start = fakeStart(() => { throw new Error("cut"); });
  await assert.rejects(p.play({ milestones: 1 }), /cut/);
  assert.match(briefs[1], /Restore the open goal in engineering\/goal\.md before planning more work/);
  // Another T3 doesn't have the name that this one pinned.
  briefs.length = 0;
  records.delete(`program/${run.id.slice(0, 8)}/name`);
  await assert.rejects(next(p), /cut/);
  assert.match(briefs[1], /Restore the open goal in engineering\/goal\.md before planning more work/);
});

test("a milestone planned again says of a build that left no work that it did, and names no branch", async () => {
  const p = product();
  T3.start = fakeStart(({ name: workflow }, _, { key }) => {
    p.runs.push({ id: "build", title: "Built", workflow, key, status: "stopped", endedAt: "now" });
    records.set("run-results/build", { disposition: "stopped", outcome: "no access to GitHub", worktree: null, branch: null, head: null, score: null, summary: null });
    commands.runs.build = { run: { runId: "build", workflow, status: "stopped", endedAt: "then" }, steps: [{ name: "onEnd", kind: "step", status: "completed" }] };
    return { runId: "build" };
  });
  T3.ask = () => Effect.succeed({ value: { choice: "stop" } });
  await assert.rejects(p.play({ milestones: 1 }), /Export: stopped: .*Not merged\. /);
  await assert.rejects(next(p), /./);
  const again = [...p.hub.issues.values()].flatMap(({ comments }) => comments.map(({ body }) => body)).find((body) => body.includes("is planned again"));
  assert.match(again, /ended stopped: .*\. It left no work\./);
  assert.doesNotMatch(again, /stays on/);
});

test("what the owner said to the architect of a milestone reaches the architect of the run that plans it again", async () => {
  const p = product();
  const briefs = [];
  T3.agent = p.history.agent((name, { brief }) => {
    briefs.push(brief);
    if (briefs.length === 1) return { outcome: "failed", reason: "the agent could not be started: no seat" };
    return { outcome: "done", value: { done: false, title: "", task: "", note: "", question: "Which columns?" } };
  });
  T3.ask = (name) => Effect.succeed({ value: name === "milestone-1/stuck-1" ? { choice: "again", reason: "Use CSV." } : { choice: "stop" } });
  await assert.rejects(p.play({ milestones: 1 }), /owner/);
  const { length } = briefs;
  await assert.rejects(next(p), /owner/);
  assert.match(briefs[length], /after a session gave no result: Use CSV\./);
});

test("the reason of a stop at a question of the architect reaches the architect of the run that plans the milestone again", async () => {
  const p = product();
  const briefs = [];
  T3.agent = p.history.agent((name, { brief }) => {
    briefs.push(brief);
    return { outcome: "done", value: { done: false, title: "", task: "", note: "", question: "Which columns?" } };
  });
  T3.ask = () => Effect.succeed({ value: { choice: "stop", reason: "Use CSV only when we go on." } });
  await assert.rejects(p.play({ milestones: 1 }), /owner/);
  await assert.rejects(next(p), /owner/);
  assert.match(briefs[1], /asked by the architect "Which columns\?" ended the program: Use CSV only when we go on\./);
});

test("the reason of a stop at the work of a milestone reaches the architect of the run that plans it again", async () => {
  const p = product();
  const briefs = [];
  T3.agent = p.history.agent((name, { brief }) => {
    briefs.push(brief);
    return { outcome: "done", value: { done: false, title: "Export", task: "Export", note: "" } };
  });
  T3.ask = () => Effect.succeed({ value: { choice: "stop", reason: "The header is missing." } });
  await assert.rejects(p.play({ milestones: 1, autoMerge: false }), /Not merged/);
  await next(p).catch(() => {});
  assert.match(briefs[1], /asked about the work of "Export" on milestone\/abcd1234-m1, chose "stop": The header is missing\./);
});

test("a later answer that repeats a part of an earlier one reaches the next architect as well, and none comes twice", async () => {
  const p = product();
  const briefs = [];
  let started = false;
  T3.agent = p.history.agent((name, { brief }) => {
    briefs.push(brief);
    return started ? { outcome: "done", value: { done: false, title: "Export", task: "Export", note: "" } } : { outcome: "failed", reason: "the agent could not be started: no seat" };
  });
  const said = [{ choice: "again", reason: "Use CSV and XML." }, { choice: "stop", reason: "Use CSV" }];
  T3.ask = () => Effect.sync(() => ({ value: said.shift() }));
  await assert.rejects(p.play({ milestones: 1 }), /owner/);
  started = true;
  const { length } = briefs;
  await next(p).catch(() => {});
  assert.deepEqual(briefs[length].match(/after a session gave no result: .*/g), ["Use CSV and XML.", "Use CSV"].map((words) => `after a session gave no result: ${words}`));
});
