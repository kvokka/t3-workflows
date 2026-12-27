// The architect's claim that the goal is reached, on the program's branches of two repositories. The tests cover its
// evidence, the CI of the final commits, the independent review of the goal, and the retirement of the PRD.md of a
// platform.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fakeGitHub } from "../support/github.mjs";
import { forgetLooks } from "../support/records.mjs";
import { mapOf, provenTo, sandbox } from "../support/repos.mjs";
import { assertReviewBrief, beforeStep, commands, fakeAgent, git, records } from "../support/runtime.mjs";

const { checkedGate, ciOf } = await import("../../workflows/src/ci/ci.mjs");
const { architect } = await import("../../workflows/src/program/architect.mjs");
const { checkGoal } = await import("../../workflows/src/program/completion.mjs");
const { readPrompts } = await import("../../workflows/src/sessions/prompts.mjs");
const { settingsFrom } = await import("../../workflows/src/settings/file.mjs");

const folders = [];
after(() => folders.forEach((cleanup) => cleanup()));
const prompts = await readPrompts("program", ["milestone", "prd", "by-epic", "completion", "stand"], "English").run();
const settings = settingsFrom("", "settings.toml");
const branch = "program/p";
const write = (cwd, file, body) => {
  mkdirSync(dirname(join(cwd, file)), { recursive: true });
  writeFileSync(join(cwd, file), body);
};
const commit = (cwd, files = {}) => {
  for (const [file, body] of Object.entries(files)) write(cwd, file, body);
  git(cwd, "add", "-A");
  git(cwd, "commit", "-qm", "work");
  return git(cwd, "rev-parse", "HEAD");
};
const gate = (command) => JSON.stringify({ scripts: [{ name: "ci", command }] });
// Each CI counts its runs beside its repository, and is red while the README of its commit says so.
const counted = (repo) => gate(`echo checked >> ../${repo}.ci; ! grep -q broken README.md`);

const text = "Add export";
const plan = { done: false, title: "Build", task: "Export", note: "In progress" };
const address = { criterion: "Export", repo: "service", file: "tests/export.js", line: 3 };
const page = { criterion: "Guide", repo: "platform", file: "README.md", line: 1 };
const done = { done: true, title: "", task: "", note: "Export verified", coverage: [address] };

// A product of two repositories, each on the program's branch, where the service has a test of the export. `plans(goal,
// ...answers)` is the planning of a milestone: `answers` are what the architect's turns give, in order, and `reviews`
// what the completion reviews do (no gap when it is empty). It leaves what the sessions were told in `briefs` and
// `reviewed`, the goal that landed in `landed` and the public notice of an end in `notice`.
const product = () => {
  records.clear();
  const { dir, repo, cleanup } = sandbox("program-completion");
  folders.push(cleanup);
  process.env.TMPDIR = dir;
  const platform = repo("product", { files: { "README.md": "Product manual", "t3.json": counted("product"), "engineering/platform.toml": mapOf("service") } });
  const service = repo("service", { files: { "README.md": "Service manual", "t3.json": counted("service") } });
  // Milestone 1 with the workflow's own record, below which a passer-by wrote.
  const hub = fakeGitHub("https://github.com/o/product");
  const issue = "https://github.com/o/product/issues/1";
  hub.issue(issue);
  hub.issue(`${issue}1`, { viewerDidAuthor: true, parent: issue, title: "Milestone 1", body: "Task\n\n<!-- t3 program test m1 -->", state: "CLOSED" });
  hub.comment(`${issue}1`, "QA 1 passed\n\n<!-- t3 program test m1 qa-1 -->", { viewerDidAuthor: true });
  hub.comment(`${issue}1`, "PRIVATE words of a passer-by\n\n<!-- t3 program test m1 qa-2 -->", { viewerDidAuthor: false });
  const places = { platform, service };
  const at = (ref) => Object.fromEntries(Object.entries(places).map(([name, path]) => [name, git(path, "rev-parse", ref)]));
  const p = { dir, platform, service, reviews: [], setup: { bases: at("main"), worktree: platform, places, repos: { service } }, heads: () => at(branch) };
  for (const path of [platform, service]) git(path, "switch", "-qc", branch);
  for (const path of [platform, service]) provenTo(path, branch);
  commit(service, { [address.file]: "\n\ntest('export', verifyExport);\n" });
  p.checks = (repo) => readFileSync(join(dir, "o", `${repo}.ci`), "utf8").trim().split("\n").length;
  p.plans = (goal, ...answers) => {
    Object.assign(p, { briefs: [], reviewed: [], sessions: [], landed: undefined, notice: undefined });
    forgetLooks();
    Object.assign(p.setup, { planning: p.heads(), heads: p.heads() });
    T3.agent = fakeAgent((name, { brief, model, thread }) => {
      p.sessions.push({ name, brief, model, thread });
      if (name.startsWith("completion-")) {
        assertReviewBrief(brief);
        p.reviewed.push(brief);
        return p.reviews.shift() ?? { outcome: "done", value: { gaps: [] } };
      }
      assert.equal(name, `milestone-${p.briefs.length + 1}`);
      p.briefs.push(brief);
      const draft = answers.shift();
      return { outcome: "done", value: typeof draft === "function" ? draft() : draft };
    });
    return architect({
      input: { project: platform, goal, base: "main" }, run: { id: "test" }, settings: p.settings ?? settings, refs: "/refs.toml",
      id: "test", n: 2, branch, headline: "Export", where: "", setup: p.setup, issue, prompts, endIfClosed: () => Effect.void,
      previous: "Previous report", land: (goal) => Effect.sync(() => { p.landed = goal; return { pulls: "" }; }),
      end: (reason, _, notice) => { p.notice = notice; return Effect.fail(new Error(reason)); },
    }).run();
  };
  return p;
};
const verdict = (value) => ({ outcome: "done", value });

// A damaged draft can reach this guard directly, never through a successful agent result.
test("a final draft with a blank note or no coverage is refused by the goal check itself", async () => {
  const setup = { places: {} };
  for (const invalid of [{ note: " \t" }, { coverage: undefined }, { coverage: [] }])
    await assert.rejects(checkGoal({ setup, branch }, { ...done, ...invalid }).run(), /nonempty final note|Give coverage/);
});

test("coverage that names no committed line of the program goes back to the architect, and ends the program with its last turn", async () => {
  const p = product();
  git(p.service, "switch", "-q", "main");
  commit(p.service, { "only-here.js": "\n\nabsent from the program" });
  git(p.service, "switch", "-q", branch);
  write(p.service, ".git/info/exclude", "untracked.js\n");
  write(p.service, "untracked.js", "\n\nonly on disk");
  for (const change of [
    { criterion: " " }, { repo: "constructor" }, { file: "" }, { file: "only-here.js" }, { file: "untracked.js" },
    { line: 0 }, { line: 1 }, { line: 4 },
  ]) {
    const next = await p.plans(text, { ...done, coverage: [page, { ...address, ...change }] }, plan);
    assert.equal(next.done, false);
    assert.match(p.briefs[1], /workflow refused/);
  }
  await assert.rejects(p.plans(text, ...Array(3).fill({ ...done, coverage: [{ ...address, line: 0 }] })), /coverage/);
  assert.equal(p.reviewed.length, 0);
});

test("a member's checkout that is off the program's branch or not clean waits for whoever changed it, and the architect gets no turn with it", async () => {
  const p = product();
  write(p.service, "untracked.js", "only on disk");
  await assert.rejects(p.plans(text, done, plan), /Expected a clean program\/p in \S+service .*\. Move your work away, then run t3 workflow resume test$/);
  assert.equal(p.briefs.length, 0);
  git(p.service, "stash", "-qu");
  git(p.service, "switch", "-q", "main");
  await assert.rejects(p.plans(text, done, plan), /Expected a clean program\/p in \S+service .*, found main .*Move your work away and switch back to program\/p, then run t3 workflow resume test$/);
  assert.equal(p.briefs.length, 0);
  git(p.service, "switch", "-q", branch);
  assert.ok((await p.plans(text, done)).done);
});

test("a gap the completion review finds goes to the architect's next turn; a review that fails or does not fit ends the run", async () => {
  const p = product();
  for (const gap of ["Missing import criterion", "Unresolved owner obligation", "QA result was not checked"]) {
    p.reviews = [verdict({ gaps: [gap] })];
    assert.equal((await p.plans(text, done, plan)).done, false);
    assert.match(p.briefs[1], new RegExp(gap));
    assert.equal(p.reviewed.length, 1);
  }
  p.reviews = [{ outcome: "failed", reason: "unavailable" }];
  await assert.rejects(p.plans(text, done), /Completion review failed: Session state unknown.*completion-1/);
  // A blank gap is the reviewer's to correct: the result is refused as a submission that does not fit.
  p.reviews = [verdict({ gaps: ["Missing import criterion", " "] })];
  await assert.rejects(p.plans(text, done), /Completion review failed: Result missing or invalid.*completion-1/);
});

test("the reviewer of a reached goal is a new session on the architect's model, and gets the goal, the report, the coverage and the heads", async () => {
  const p = product();
  p.settings = { ...settings, roles: { ...settings.roles, architect: { client: "claude", model: "opus", effort: "max" } } };
  const checked = await p.plans(text, { ...done, coverage: [page, address] });
  assert.match(p.reviewed[0], /Add export.*Previous report.*Export verified.*Claimed coverage.*service\/tests\/export.js:3/s);
  const written = readFileSync(/`(\S+\/brief-\S+\.md)`/.exec(p.reviewed[0])[1], "utf8");
  assert.match(written, /issues\/11\n\nQA 1 passed/);
  assert.doesNotMatch(written, /PRIVATE/);
  assert.deepEqual(p.landed.heads, p.heads());
  for (const head of Object.values(p.landed.heads)) assert.ok(p.reviewed[0].includes(head));
  assert.match(checked.note, /Guide.*platform\/README.md:1.*Export.*service\/tests\/export.js:3/s);
  assert.deepEqual(p.sessions.map((s) => s.name), ["milestone-1", "completion-1"]);
  for (const { brief, model, thread } of p.sessions) {
    assert.deepEqual(model, { instanceId: "claudeAgent", model: "opus", options: [{ id: "effort", value: "max" }] });
    assert.equal(thread, undefined);
    assert.ok(brief.startsWith("[EP: coder]\n[EP refs: /refs.toml]\n"));
  }
});

test("a red CI goes to the architect before any review, a repair runs it again, and a member the program did not change needs none", async () => {
  const p = product();
  assert.ok((await p.plans(text, done)).done);
  assert.deepEqual([p.checks("product"), p.checks("service")], [1, 1]);
  commit(p.platform, { "README.md": "broken" });
  assert.equal((await p.plans(text, done, plan)).done, false);
  assert.match(p.briefs[1], /platform CI.*failed/);
  assert.equal(p.reviewed.length, 0);
  commit(p.platform, { "README.md": "Product manual" });
  commit(p.service, { "README.md": "broken" });
  await assert.rejects(p.plans(text, done, done, done), /service CI.*failed/);
  assert.match(p.notice, /Final CI failed.*goal-ci-3\/service.*run=test/);
  assert.ok(!p.notice.includes(p.dir));
  assert.equal(p.reviewed.length, 0);
  const before = p.checks("service");
  p.setup.bases.service = p.heads().service;
  assert.ok((await p.plans(text, done)).done);
  assert.equal(p.checks("service"), before);
});

test("the architect gets no turn with what somebody left in the worktree before the final CI, which refused it", async () => {
  const p = product();
  const { step } = T3;
  beforeStep("goal-ci-1", () => write(p.platform, "notes.md", "personal"));
  try {
    await assert.rejects(p.plans(text, done, plan), /Expected a clean program\/p in .*with 1 uncommitted paths\. Move your work away, then run t3 workflow resume test$/);
  } finally {
    T3.step = step;
  }
  assert.equal(p.briefs.length, 1);
});

test("files that the final CI leaves in the worktree go to the architect with its reason, and do not count as somebody else's", async (t) => {
  const { step } = T3;
  t.after(() => { T3.step = step; });
  const p = product();
  commit(p.platform, { "t3.json": JSON.stringify({ scripts: [{ name: "ci", command: "touch leftover" }] }) });
  const tidy = () => (rmSync(join(p.platform, "leftover")), plan);
  assert.equal((await p.plans(text, done, tidy)).done, false);
  assert.match(p.briefs[1], /platform CI.*failed/);
  // The run still knows where the members stood.
  await assert.rejects(p.plans(text, done, () => {
    beforeStep("plan-files-2", () => commit(p.service, { "mine.txt": "mine" }));
    return tidy();
  }), /Expected a clean program\/p in \S+service .*Move your work away/);
});

test("a green CI of the same commit and command is not run again, and one of another command is", async () => {
  const p = product();
  const setup = { worktree: p.platform, branch };
  const ci = await ciOf(1, { run: "r1", project: true, setup, logs: join(p.dir, "ci"), budgets: { ci: 30 } }).run();
  assert.equal(ci.code, 0);
  assert.ok((await p.plans(text, done)).done);
  assert.equal(p.checks("product"), 1);
  await checkedGate(p.platform, branch).set({ head: ci.head, ci: "different", log: ci.log }).run();
  assert.ok((await p.plans(text, done)).done);
  assert.equal(p.checks("product"), 2);
});

test("only a goal that is the PRD.md of the platform has to be retired: another goal file finishes with the PRD and its links in place", async () => {
  const p = product();
  await assert.rejects(p.plans("PRD.md", done, done, done), /No retirement/);
  commit(p.platform, { "PRD.md": "# New product\nExport\n", "ROADMAP.md": "[Goal](PRD.md#export)", "brief.md": text });
  assert.ok((await p.plans("brief.md", done)).done);
  assert.doesNotMatch(p.briefs[0], /PRD\.md|prdSource|retirement/);
  assert.equal((await p.plans("./PRD.md", done, plan)).done, false);
  assert.match(p.briefs[0], /Retiring `PRD.md`.*`prdSource`/s);
  assert.match(p.briefs[1], /PRD.md is still on/);
  assert.equal((await p.plans("./PRD.md", plan)).done, false);
});

// A product whose PRD was its goal from the start, then retired. `source`: the last commit that holds it.
const retired = (files = {}) => {
  const p = product();
  p.setup.bases.platform = commit(p.platform, { "PRD.md": "# New product\nExport\n", "ROADMAP.md": "[Goal](PRD.md#export)" });
  p.source = p.setup.bases.platform;
  git(p.platform, "rm", "-q", "PRD.md");
  commit(p.platform, files);
  p.finish = { ...done, prdSource: p.source };
  p.restore = (from = p.source) => {
    git(p.platform, "restore", "--source", from, "--", "PRD.md", "ROADMAP.md");
    commit(p.platform);
  };
  return p;
};

test("a run interrupted after the retirement commit goes on from Git, once every pointer to the PRD is gone and its last commit is named", async () => {
  const p = retired({ "engineering/laws/docs.md": "Keep the root `PRD.md` until completion.", "README.md": "[Other brief](docs/PRD.md)" });
  await assert.rejects(p.plans("PRD.md", plan, plan, plan), /Restore the open goal in PRD\.md before planning more work/);
  const clear = () => (commit(p.platform, { "ROADMAP.md": "No open work" }), p.finish);
  const closed = await p.plans("PRD.md", p.finish, clear);
  assert.match(p.briefs[1], /Pointers to PRD.md remain in ROADMAP.md\./);
  assert.ok(closed.note.includes(p.source));
  assert.ok(p.reviewed[0].includes(`${p.source}:PRD.md`));
  assert.ok((await p.plans("PRD.md", p.finish)).done);
  commit(p.platform, { "AGENTS.md": "Read `PRD.md`.", "CLAUDE.md": "@./PRD.md", "engineering/overview.md": "[goal]: ../PRD.md", "docs/guide.md": "[Goal](/PRD.md)", "docs/notes.MD": "[Goal](../PRD.md)", "docs/site.html": '<a href = "../PRD.md">Goal</a>', "docs/start.mdx": "[Goal](../PRD.md)" });
  await assert.rejects(p.plans("PRD.md", p.finish, p.finish, p.finish), /AGENTS.md, CLAUDE.md, docs\/guide.md, docs\/notes.MD, docs\/site.html, docs\/start.mdx, engineering\/overview.md/);
  await assert.rejects(p.plans("PRD.md", done, done, done), /prdSource/);
  const wrong = { ...p.finish, prdSource: git(p.platform, "rev-parse", "HEAD") };
  await assert.rejects(p.plans("PRD.md", wrong, wrong, wrong), /prdSource/);
});

test("an architect that finds a gap after the retirement puts the goal back before it hands work to the next build", async () => {
  const p = retired();
  const reopened = await p.plans("PRD.md", plan, () => (p.restore(), plan));
  assert.match(p.briefs[1], /workflow refused/);
  assert.equal(reopened.task, plan.task);
  assert.match(readFileSync(join(p.platform, "PRD.md"), "utf8"), /Export/);
});

// The parent of the retirement alone can hide a missing criterion. A moved main must not change the comparison.
test("the reviewer compares the retired goal with the one at the program's start, and passes a criterion removed only on the owner's decision", async () => {
  const p = product();
  const start = p.setup.bases.platform = commit(p.platform, { "PRD.md": "Export\nImport\n", "ROADMAP.md": "[Goal](PRD.md)" });
  const retire = () => {
    git(p.platform, "rm", "-q", "PRD.md");
    commit(p.platform, { "ROADMAP.md": "No open work" });
  };
  const reduced = { ...done, prdSource: commit(p.platform, { "PRD.md": "Export\n" }) };
  retire();
  git(p.platform, "branch", "-f", "main", "HEAD");
  // A review that does not account for the difference is no review.
  await assert.rejects(p.plans("PRD.md", reduced), /Completion review failed: Result missing or invalid/);
  assert.equal(p.landed, undefined);
  for (const brief of [p.briefs[0], p.reviewed[0]]) assert.ok(brief.includes(`${start}:PRD.md`));
  assert.ok(p.reviewed[0].includes(`${reduced.prdSource}:PRD.md`));
  assert.match(p.reviewed[0], /owner.*-Import/s);
  p.reviews = [verdict({ gaps: ["No owner decision removes Import"] })];
  const reopen = () => {
    git(p.platform, "restore", "--source", reduced.prdSource, "--", "PRD.md", "ROADMAP.md");
    commit(p.platform);
    return plan;
  };
  assert.equal((await p.plans("PRD.md", reduced, reopen)).task, plan.task);
  assert.match(p.briefs[1], /Restore the goal.*No owner decision removes Import/s);
  const authorized = { ...done, prdSource: commit(p.platform, { "engineering/decisions.md": "Owner decision 7. Drop Import." }) };
  retire();
  p.reviews = [verdict({ gaps: [], scope: "Import removed by owner decision 7 in engineering/decisions.md." })];
  const finished = await p.plans("PRD.md", authorized);
  assert.ok(finished.done);
  assert.equal(p.landed.prdDiff, undefined);
  assert.doesNotMatch(finished.note, /-Import|decision 7/);
});

test("a gap of the goal review reopens a retirement, and an internal pointer need not come back with the goal", async () => {
  const p = product();
  p.setup.bases.platform = commit(p.platform, { "PRD.md": "Export\n", "AGENTS.md": "Read PRD.md", "ROADMAP.md": "Goal: PRD.md" });
  const source = p.setup.bases.platform;
  p.reviews = [verdict({ gaps: ["Missing Export tests"] })];
  const more = await p.plans("PRD.md", () => {
    git(p.platform, "rm", "-q", "PRD.md");
    commit(p.platform, { "ROADMAP.md": "Complete", "AGENTS.md": "Read the roadmap" });
    return { ...done, prdSource: source };
  }, () => {
    git(p.platform, "restore", "--source", source, "--", "PRD.md", "ROADMAP.md");
    commit(p.platform);
    return plan;
  });
  assert.match(p.briefs[1], /Missing Export tests/);
  assert.equal(more.task, plan.task);
  assert.equal(readFileSync(join(p.platform, "AGENTS.md"), "utf8"), "Read the roadmap");
});

test("a file planning may not change goes back to the architect: restored, the plan stands, and left as it is, it ends the program", async () => {
  const p = product();
  const start = commit(p.platform, { "PRD.md": "Export\n" });
  const meddle = () => (commit(p.platform, { "PRD.md": "Other work" }), plan);
  const restored = await p.plans("PRD.md", meddle, () => (git(p.platform, "revert", "--no-edit", "HEAD"), plan));
  assert.match(p.briefs[1], new RegExp(`workflow refused.*Planning changed PRD.md.*restore the file to ${start}`));
  assert.equal(restored.task, plan.task);
  assert.equal(restored.heads.platform, p.heads().platform);
  await assert.rejects(p.plans("PRD.md", meddle, plan, plan), /Planning changed PRD.md/);
  assert.equal(p.briefs.length, 3);
  assert.match(p.notice, /Planning changed files it may not.*plan-files-3/);
});

test("a final CI that has no place for its log is a failure for the architect, and no question to a person", async () => {
  const p = product();
  const { ciLogs } = await import("../../workflows/src/engine/files.mjs");
  write(dirname(ciLogs("test")), "ci", "occupied");
  assert.equal((await p.plans(text, done, plan)).done, false);
  assert.match(p.briefs[1], /ENOTDIR/);
});

test("a status that Git cannot give before the final CI is no change of somebody else", async (t) => {
  const p = product();
  const { commands, refused } = await import("../support/runtime.mjs");
  const { step } = T3;
  t.after(() => { T3.step = step; commands.on = null; });
  beforeStep("goal-ci-1", () => {
    commands.on = (file, args) => {
      if (file === "git" && args.includes("--porcelain=v2")) {
        commands.on = null;
        return refused("disk read failed");
      }
    };
  });
  assert.equal((await p.plans(text, done, plan)).done, false);
  assert.match(p.briefs[1], /disk read failed/);
});

test("a CI command that somebody changes right behind the look at the checkout waits for them, and the architect gets no turn with it", async (t) => {
  const p = product();
  const { commands } = await import("../support/runtime.mjs");
  const { step } = T3;
  t.after(() => { T3.step = step; commands.on = null; });
  beforeStep("goal-ci-1/service", () => {
    commands.on = (file, args) => {
      if (file === "git" && args.includes("--porcelain=v2")) {
        commands.on = null;
        const prior = git(p.service, ...args);
        write(p.service, "t3.json", gate("echo personal"));
        return prior;
      }
    };
  });
  await p.plans(text, done, plan).catch(e => assert.match(e.message, /Working files differ|Expected a clean/));
  assert.match(readFileSync(join(p.service, "t3.json"),"utf8"), /personal/);
  if (p.briefs[1]) assert.match(p.briefs[1], /Working files differ/);
  assert.equal(p.briefs.length,1);
});

test("a budget that somebody changes right behind the look at the checkout waits for them as well", async (t) => {
  const p = product();
  const { commands } = await import("../support/runtime.mjs");
  const { step } = T3;
  t.after(() => { T3.step = step; commands.on = null; });
  beforeStep("goal-ci-1/service", () => {
    commands.on = (file, args) => {
      if (file !== "git" || !args.includes("--porcelain=v2")) return;
      commands.on = null;
      const before = git(p.service, ...args);
      write(p.service, "mise.toml", "[env]\nCI_BUDGET_SECONDS = 0\n");
      return before;
    };
  });
  await assert.rejects(p.plans(text, done, plan), /Expected a clean .*Move your work away/);
  assert.equal(p.briefs.length, 1);
});

test("a commit in a member that comes after the planning session waits for its author, also right before the next session", async (t) => {
  const { step } = T3;
  t.after(() => { T3.step = step; });
  for (const [when, briefs] of [["plan-files-1", 1], ["milestone-1/checkout", 0], ["milestone-2/checkout", 1]]) {
    const p = product();
    beforeStep(when, () => commit(p.service, { "mine.txt": "mine" }));
    await assert.rejects(p.plans(text, { ...done, coverage: [{ ...address, line: 0 }] }, plan), /Expected a clean program\/p in \S+service at \w+, found .*away, then run t3 workflow resume test$/i, when);
    assert.equal(p.briefs.length, briefs, when);
    T3.step = step;
  }
});

test("a member that the architect itself commits to or switches goes back to the architect, and so does the platform", async () => {
  const p = product();
  const meddle = () => (commit(p.service, { "extra.txt": "planned" }), plan);
  assert.equal((await p.plans(text, meddle, () => (git(p.service, "reset", "-q", "--hard", "HEAD~"), plan))).task, plan.task);
  assert.match(p.briefs[1], /Planning changed service from \w+ to \w+/);
  for (const path of [p.service, p.platform]) {
    const leave = () => (git(path, "switch", "-qc", "side"), plan);
    assert.equal((await p.plans(text, leave, () => (git(path, "switch", "-q", branch), plan))).task, plan.task);
    assert.ok(p.briefs[1].includes(`left ${path} on side. Switch it back to program/p`));
  }
});

test("what the final CI of a member leaves there goes to the architect until it is gone, and an edit of it waits for whoever made it", async (t) => {
  const { step } = T3;
  t.after(() => { T3.step = step; });
  const p = product();
  const leftover = join(p.service, "leftover");
  commit(p.service, { "t3.json": gate("echo checked >> ../service.ci; echo rubbish > leftover") });
  await assert.rejects(p.plans(text, done, done, done), /Your last session left 1 uncommitted paths in \S+service, and 1 of them are there now\. Take them out/);
  assert.match(p.briefs[1], /service CI for \w+ failed \(exit 0\)[^]*Take what CI left in \S+service out of it/);
  assert.deepEqual([p.briefs.length, p.checks("service")], [3, 1]);
  rmSync(leftover);
  assert.equal((await p.plans(text, done, () => (rmSync(leftover), plan))).task, plan.task);
  beforeStep("milestone-2/checkout", () => write(p.service, "leftover", "mine"));
  await assert.rejects(p.plans(text, done, () => assert.fail("a session with the edit")), /with 1 uncommitted paths as they were, found .*Move your work away, then run t3 workflow resume test\. If all of it/);
  assert.equal(readFileSync(leftover, "utf8"), "mine");
});

test("a commit that the final CI of a member makes goes to the architect", async () => {
  const p = product();
  commit(p.service, { "t3.json": gate("git -c user.name=t -c user.email=t@example.org commit --allow-empty -qm generated") });
  assert.equal((await p.plans(text, done, () => (git(p.service, "reset", "--soft", "HEAD~"), plan))).task, plan.task);
  assert.match(p.briefs[1], /service CI/);
});

test("a member's worktree that somebody moves away pauses the program, also in the last turn of the architect", async (t) => {
  const { step } = T3;
  t.after(() => { T3.step = step; });
  const bad = { ...done, coverage: [{ ...address, line: 0 }] };
  for (const when of ["goal-3", "goal-ci-3/service"]) {
    const p = product();
    beforeStep(when, () => renameSync(p.service, `${p.service}.away`));
    await assert.rejects(p.plans(text, bad, bad, done), /Missing worktree \S+service\. Put it back there, then run t3 workflow resume test$/, when);
    assert.equal(p.briefs.length, 3);
    T3.step = step;
  }
});

test("a roadmap that the architect left uncommitted goes back to the architect, and a later change to it waits for its author", async (t) => {
  const p = product();
  const { step } = T3;
  t.after(() => { T3.step = step; });
  const draft = () => (write(p.platform, "ROADMAP.md", "Export"), plan);
  assert.equal((await p.plans(text, draft, () => (commit(p.platform), plan))).task, plan.task);
  assert.match(p.briefs[1], /Your last session left 1 uncommitted paths in \S+product, .*Commit what belongs to the plan and take the rest out/);
  beforeStep("plan-files-1", () => write(p.platform, "ROADMAP.md", "Export more"));
  await assert.rejects(p.plans(text, () => (write(p.platform, "ROADMAP.md", "Export now"), plan), plan), /with 1 uncommitted paths as they were, found .*changed since\. Move your work away/);
  assert.equal(p.briefs.length, 1);
});

test("a program that the owner ends after a failed planning session ends, whatever that session left", async (t) => {
  const p = product();
  const { ask } = T3;
  t.after(() => { T3.ask = ask; delete commands.threads.lost; });
  commands.threads.lost = { threadId: "lost", status: "completed", activeRunId: null };
  T3.ask = () => Effect.succeed({ value: { choice: "stop" } });
  const plans = p.plans(text);
  T3.agent = fakeAgent(() => {
    write(p.platform, "ROADMAP.md", "Half a plan");
    return { outcome: "failed", reason: "the agent did not return a result: it ended", thread: { threadId: "lost" } };
  });
  await assert.rejects(plans, /architect gave no result/);
});

test("a final CI that switches the branch of the platform goes to the architect", async () => {
  const p = product();
  commit(p.platform, { "t3.json": gate("git switch -qc generated") });
  assert.equal((await p.plans(text, done, () => (git(p.platform, "switch", "-q", branch), plan))).task, plan.task);
  assert.match(p.briefs[1], /platform CI/);
});
