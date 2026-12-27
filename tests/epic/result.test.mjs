// How an epic ends: its result over the platform and its members, a neighbour outside the plan among them. It goes from
// the architect's commits through the loops, their requests of each other and the checks before it passes.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { wordKey } from "../support/records.mjs";
import { disturbEach, personal, stopEach } from "../support/person.mjs";
import { GATE, mapOf, sandbox } from "../support/repos.mjs";
import { beforeStep, commands, fakeStart, git, records, replay } from "../support/runtime.mjs";

T3.stop = (reason) => Effect.fail(new Error(reason));
const { default: epic } = await import("../../workflows/epic.mjs");
const { planAnswersOf } = await import("../../workflows/src/epic/schema.mjs");
const { fromText } = await import("../../workflows/src/engine/step.mjs");
const { CHANGED_LAWS } = await import("../../workflows/src/epic/loops.mjs");
const { tree } = await import("../../workflows/src/git/tree.mjs");
const { declare, seenBy } = await import("../../workflows/src/loop/board.mjs");

// The platform's CI fails on a decision that says so.
const gate = '{"scripts":[{"name":"ci","command":"if grep -qx red engineering/decisions.md; then exit 42; fi"}]}';
const head = (path) => git(path, "rev-parse", "HEAD");
const write = (path, file, text) => {
  mkdirSync(dirname(join(path, file)), { recursive: true });
  writeFileSync(join(path, file), text);
};
const commit = (path, file, text = "changed", files = ["."]) => {
  write(path, file, text);
  git(path, "add", ...files);
  git(path, "commit", "-qm", `test: change ${file}`);
  return head(path);
};
const answer = (value) => ({ outcome: "done", value });

// The epic `id`, with a task for each of `jobs`. `plans[name]` is what the architect does in its session of that name,
// given its brief. `loop` is what a loop does in its repository, which may differ from a passed result in the fields it
// returns. `summary` is what happens while the summary is written, and `ask` is the owner's answer.
const stage = (t, id, { members = ["api", "web"], jobs = [members[0]], plans = {}, loop = ({ path }) => { commit(path, "feature"); }, summary, ask } = {}) => {
  const { repo, cleanup } = sandbox("epic-result");
  t.after(cleanup);
  records.clear();
  const names = ["platform", ...members];
  const places = Object.fromEntries(names.map((name) => [name, repo(name, {
    files: { "t3.json": name === "platform" ? gate : GATE, ...(name === "platform" && { "engineering/platform.toml": mapOf(...members) }) },
  })]));
  const bases = Object.fromEntries(names.map((name) => [name, head(places[name])]));
  const { agent, journal, run } = replay();
  const briefs = new Map();
  const loops = []; // the input of each loop, with its wave
  const runs = [];
  T3.agent = agent((name, { brief }) => {
    briefs.set(name, brief);
    if (name.startsWith("scout-")) return answer({ involved: true, digest: name });
    if (name === "summary") {
      summary?.(places);
      return answer({ done: "built", owner: [], details: "" });
    }
    assert.match(name, /^plan-\d+$/);
    plans[name]?.(places, brief);
    return answer({
      title: "Build", shared: "", criteria: ["built"], seams: [], repos: jobs.map((repo) => ({ repo, task: "build", done: "works" })),
    });
  });
  T3.ask = (name) => ask ? Effect.sync(() => ({ value: typeof ask === "function" ? ask(name) : ask })) : assert.fail("the owner is asked");
  T3.runs = ({ keyPrefix }) => Effect.sync(() => runs.filter((r) => r.key.startsWith(keyPrefix)));
  T3.start = fakeStart(async ({ name }, input, { key }) => {
    const { repo } = input.parent.epic;
    const [, wave] = key.split("/");
    const given = await loop({ repo, wave, input, path: places[repo], places });
    const { status = "completed", ...fields } = given ?? {};
    loops.push({ ...input, wave });
    const runId = key.replaceAll("/", "-");
    runs.push({ id: runId, workflow: name, key, title: "build", status, endedAt: "now" });
    commands.runs[runId] = { run: { runId: runId, workflow: name, status, endedAt: "then" }, steps: [{ name: "onEnd", kind: "step", status: "completed" }] };
    const left = await tree(input.worktree).run();
    records.set(wordKey(input.worktree, `epic/${id.slice(0, 8)}`), { run: runId, at: left });
    if (status !== "cancelled") records.set(`run-results/${runId}`, {
      disposition: "passed", outcome: "checked", head: head(input.worktree), branch: `epic/${id}`, worktree: input.worktree,
      score: 9, summary: `latest ${repo}`, left, ...fields,
    });
    return { runId };
  });
  const body = epic.body({ project: places.platform, worktrees: places, task: "Build", planReviewers: [], base: "main" }, { id });
  return {
    ...places, bases, briefs, loops, journal,
    run: () => run(body),
    result: () => records.get(`run-results/${id}`),
    checked: () => [...journal.keys()].filter((name) => /^final-ci-\w+$/.test(name)),
  };
};
const headsOf = ({ repos }) => Object.fromEntries(repos.map((r) => [r.repo, r.head]));

for (const [id, name, act] of [
  ["moved", "a commit in a neighbour outside the plan", (web) => commit(web, "extra")],
  ["dirty", "an uncommitted file in a neighbour outside the plan", (web) => write(web, "edit", "unfinished")],
  ["switched", "another branch in a neighbour outside the plan", (web) => git(web, "switch", "-qc", "other")],
]) {
  test(`${name} stops the epic without a result`, async (t) => {
    const { briefs, run, result } = stage(t, id, { loop: ({ path, places }) => {
      commit(path, "feature");
      act(places.web);
    } });
    await assert.rejects(run(), /Expected a clean .*web/);
    assert.ok(!briefs.has("summary"));
    assert.equal(result(), undefined);
  });
}

test("an edit of a neighbour during the summary stops the epic, which ends once the edit is gone", async (t) => {
  const { web, run, result } = stage(t, "late", { summary: ({ web }) => write(web, "edit", "late") });
  await assert.rejects(run(), /Expected a clean .*web/);
  assert.equal(result(), undefined);
  rmSync(join(web, "edit"));
  await run();
  assert.equal(result().disposition, "passed");
});

test("what the architect alone committed passes the platform's CI once at the end, and no member's CI runs again", async (t) => {
  let planned;
  const { platform, api, bases, loops, journal, run, result, checked } = stage(t, "ok", {
    // A law the plan was made with is no change after it.
    plans: { "plan-1": ({ platform }) => { planned = commit(platform, "engineering/laws/api.md", "Version each interface"); } },
  });
  await run();
  assert.equal(result().disposition, "passed");
  assert.deepEqual(headsOf(result()), { platform: planned, api: head(api), web: bases.web });
  assert.deepEqual(checked(), ["final-ci-platform"]);
  const { head: at, code, stable } = fromText(journal.get("final-ci-platform"));
  assert.deepEqual([at, code, stable], [planned, 0, true]);
  assert.equal(loops.length, 1);
  assert.equal(loops[0].base, bases.api);
  assert.equal(loops[0].parent.epic.platform, platform);
});

test("a commit of the architect that fails the platform's CI fails the epic at that commit", async (t) => {
  let planned;
  const { run, result, checked } = stage(t, "red", {
    plans: { "plan-1": ({ platform }) => { planned = commit(platform, "engineering/decisions.md", "red\n"); } },
  });
  await run();
  assert.deepEqual(checked(), ["final-ci-platform"]);
  assert.equal(result().disposition, "failed");
  assert.ok(result().outcome.startsWith(`platform at ${planned} failed CI (exit 42)`), result().outcome);
  assert.equal(headsOf(result()).platform, planned);
});

test("a plan that commits nothing runs no CI of the platform", async (t) => {
  const { bases, run, result, checked } = stage(t, "same");
  await run();
  assert.equal(result().disposition, "passed");
  assert.deepEqual(checked(), []);
  assert.equal(headsOf(result()).platform, bases.platform);
});

test("with a task for the platform its loop reviews the architect's code from the epic's start, and no CI runs again", async (t) => {
  const { platform, bases, loops, run, result, checked } = stage(t, "tasked", {
    jobs: ["platform", "api"],
    plans: { "plan-1": ({ platform }) => { commit(platform, "service.js"); } },
    loop: ({ path }) => { commit(path, "engineering/docs/platform/overview.md"); },
  });
  await run();
  assert.equal(result().disposition, "passed");
  const { base, parent } = loops.find((loop) => loop.parent.epic.repo === "platform");
  assert.equal(base, bases.platform);
  assert.equal(git(platform, "diff", "--name-only", base, parent.head), "service.js");
  assert.equal(headsOf(result()).platform, head(platform));
  assert.deepEqual(checked(), []);
});

test("a file that planning may not change goes back to the architect, and once it is restored the work goes on", async (t) => {
  const { platform, briefs, loops, run, result } = stage(t, "restored", { plans: {
    "plan-1": ({ platform }) => { commit(platform, "service.js"); },
    "plan-2": ({ platform }) => { git(platform, "revert", "--no-edit", "HEAD"); },
  } });
  await run();
  assert.match(briefs.get("plan-2"), /the workflow, not the owner.*Planning changed service\.js.*review loop of the platform/s);
  assert.equal(loops.length, 1);
  assert.equal(result().disposition, "passed");
  assert.ok(!existsSync(join(platform, "service.js")));
});

test("a file that planning may not change and the architect keeps stops the epic before any loop", async (t) => {
  const { loops, run, result } = stage(t, "escaped", { plans: { "plan-1": ({ platform }) => { commit(platform, "service.js"); } } });
  await assert.rejects(run(), /no plan after 4 planning sessions.*service\.js.*review loop of the platform/);
  assert.equal(result().disposition, "stopped");
  assert.equal(loops.length, 0);
});

test("a stopped loop of the platform goes on with the owner's words, and the law it changed fails the epic at its end", async (t) => {
  const law = "engineering/laws/api.md";
  const { platform, briefs, loops, run, result } = stage(t, "recover", {
    jobs: ["platform", "api"],
    ask: { choice: "more", reason: "keep my work" },
    loop: ({ repo, wave, path }) => {
      if (repo === "api") return void commit(path, "feature");
      if (wave === "build") {
        write(path, law, "unfinished");
        return { status: "stopped", disposition: "stopped", summary: "outdated summary" };
      }
      assert.equal(readFileSync(join(path, law), "utf8"), "unfinished");
      assert.match(records.get("epic/recover/answers")[0].said, /asked about the loops of platform that did not pass, chose "more": keep my work/);
      commit(path, law, "finished");
    },
  });
  await run();
  assert.deepEqual(loops.map(({ wave, parent }) => [wave, parent.epic.repo]),
    [["build", "platform"], ["build", "api"], ["build-more-1", "platform"]]);
  assert.deepEqual(loops[2].parent.followUps, [{ source: "owner", text: "keep my work" }]);
  assert.equal(result().disposition, "failed");
  assert.equal(result().outcome, CHANGED_LAWS);
  assert.equal(headsOf(result()).platform, head(platform));
  // The summary tells of the latest loops only.
  assert.match(briefs.get("summary"), /latest platform/);
  assert.doesNotMatch(briefs.get("summary"), /outdated summary/);
});

test("without more rounds for a loop that did not pass, the epic goes on to fail or stops at once, as the owner says", async (t) => {
  for (const [choice, disposition, outcome] of [
    ["go on", "failed", "the loops of api did not pass"], ["stop", "stopped", "the owner ended the run after the loops"],
  ]) {
    const { api, loops, run, result } = stage(t, choice.replace(" ", "-"), {
      jobs: ["api", "web"], ask: { choice, reason: "Its header is wrong." },
      loop: ({ repo, path }) => {
        commit(path, "feature");
        if (repo === "api") return { status: "stopped", disposition: "stopped", outcome: "no progress" };
      },
    });
    if (choice === "stop") await assert.rejects(run(), { message: outcome });
    else await run();
    assert.equal(loops.length, 2);
    assert.deepEqual([result().disposition, result().outcome], [disposition, outcome]);
    // Its branch keeps the work, and the store what the owner said, for an epic that goes on. It has that once, however often the step runs.
    assert.equal(headsOf(result()).api, head(api));
    const said = `- the owner, asked about the loops of api that did not pass, chose "${choice}": Its header is wrong.`;
    const { keep, told } = planAnswersOf(choice.replace(" ", "-"));
    assert.equal(await told.run(), said);
    await keep("build-word-1", said).run();
    await keep("later", "Its header").run();
    assert.equal(await told.run(), `${said}\nIts header`);
  }
});

test("an epic goes on with the answers that an earlier version kept as one text", async () => {
  records.set("epic/old/answers", "- the owner: Use CSV.\n- the owner: Use XML.");
  const { keep, told } = planAnswersOf("old");
  assert.equal(await told.run(), "- the owner: Use CSV.\n- the owner: Use XML.");
  await keep("plan-3", "- the owner: Use both.").run();
  assert.equal(await told.run(), "- the owner: Use CSV.\n- the owner: Use XML.\n- the owner: Use both.");
});

test("a loop that answered or took in a request and did not pass goes to the owner as well, who can give it more rounds or end the epic", async (t) => {
  for (const [at, failing] of [["build-requests-1", "web"], ["build-answers-1", "api"]]) for (const choice of ["more", "go on", "stop"]) {
    const id = `${at.slice(6, 8)}${choice.replace(" ", "-")}`;
    const asked = [];
    const { loops, run, result } = stage(t, id, {
      jobs: ["api", "web"], ask: (name) => { asked.push(name); return { choice, reason: "Mend it." }; },
      loop: async ({ repo, wave }) => {
        const { rows } = await seenBy(id, repo).run();
        if (repo === "api") await declare(id, repo, [{ id: "color", to: "web", need: "blue", why: "theme" }], [], rows).run();
        else if (wave === "build-requests-1") await declare(id, repo, [], [{ from: "api", id: "color", status: "done", note: "ready" }], rows).run();
        if (wave === at) return { disposition: "stopped", outcome: "review limit" };
      },
    });
    if (choice === "stop") await assert.rejects(run(), { message: "the owner ended the run after the loops" });
    else await run();
    assert.deepEqual(asked, ["owner-1"], id);
    const more = loops.find(({ wave }) => wave === `${at}-more-1`)?.parent;
    assert.deepEqual([more?.epic.repo, more?.followUps.at(-1)], choice === "more" ? [failing, { source: "owner", text: "Mend it." }] : [undefined, undefined], id);
    assert.deepEqual([result().disposition, result().outcome], { more: ["passed", "the loops passed"], "go on": ["failed", `the loops of ${failing} did not pass`],
      stop: ["stopped", "the owner ended the run after the loops"] }[choice], id);
  }
});

test("a member can have the name of a wave of loops, with a task of the plan or without one", async (t) => {
  for (const jobs of [["build"], ["web"]]) {
    const { loops, run, result } = stage(t, `in-${jobs[0]}`, { members: ["build", "web"], jobs });
    await run();
    assert.deepEqual([result().disposition, loops.map(({ parent }) => parent.epic.repo)], ["passed", jobs]);
  }
});

// A loop of the platform commits `file` while the api asks it for something, which starts a wave after that commit.
const asking = (id, file) => async ({ repo, wave, path }) => {
  const { rows } = await seenBy(id, repo).run();
  if (repo === "api") return void await declare(id, repo, [{ id: "color", to: "platform", need: "blue", why: "theme" }], [], rows).run();
  if (wave === "build") commit(path, file);
  await declare(id, repo, [], rows.filter((q) => q.to === repo).map((q) => ({ from: q.from, id: q.id, status: "done", note: "ready" })), rows).run();
};
test("a loop of the platform that ended with unfinished work answers a request with that work still there, once the owner says to go on", async (t) => {
  for (const ended of [{ disposition: "stopped", outcome: "limit" }, { status: "cancelled" }]) {
    const id = ended.outcome ?? "cut", ask = asking(id, "feature"), { platform, run, result } = stage(t, id, { jobs: ["platform", "api"], ask: { choice: "go on" }, loop: async (at) => {
      if (at.repo !== "platform") return ask(at);
      if (at.wave === "build") return write(at.path, "draft", "half"), ended;
      return git(at.path, "add", "draft"), git(at.path, "commit", "-qm", `test: ${at.wave}`), ask(at);
    } });
    await run();
    assert.deepEqual([git(platform, "log", "-1", "--format=%s", "--", "draft"), result().disposition], ["test: build-requests-1", "passed"], id);
  }
});
test("a change of the shared laws after the plan stops the next wave", async (t) => {
  for (const [id, file] of [["law", "engineering/laws/api.md"], ["presets", "engineering/platform-presets.toml"]]) {
    const { loops, run, result } = stage(t, id, { jobs: ["platform", "api"], loop: asking(id, file) });
    await assert.rejects(run(), { message: CHANGED_LAWS });
    assert.deepEqual(loops.map(({ wave }) => wave), ["build", "build"]);
    assert.equal(result().disposition, "stopped");
  }
});

test("a change of another document of the platform after the plan lets the next waves go on", async (t) => {
  const { loops, run, result } = stage(t, "docs", { jobs: ["platform", "api"], loop: asking("docs", "engineering/docs/platform/overview.md") });
  await run();
  assert.deepEqual(loops.map(({ wave }) => wave), ["build", "build", "build-requests-1", "build-answers-1"]);
  assert.equal(result().disposition, "passed");
});

test("a request and its answer start a wave each, also after the run was interrupted between them", async (t) => {
  let pause = true;
  const { bases, loops, journal, run, result } = stage(t, "board", { jobs: ["api", "web"], loop: async ({ repo, wave, path }) => {
    const { rows } = await seenBy("board", repo).run();
    if (wave === "build-answers-1" && pause) {
      pause = false;
      throw new Error("interrupted before receipt");
    }
    if (repo === "api") await declare("board", repo, [{ id: "color", to: "web", need: "blue", why: "theme" }], [], rows).run();
    else if (wave === "build-requests-1") await declare("board", repo, [], [{ from: "api", id: "color", status: "done", note: "ready" }], rows).run();
    if (repo === "web" && wave === "build") return { comparison: {
      base: "a".repeat(40), head: head(path), format: "txt", description: "Paint blue", folder: path, before: "b".repeat(64), after: "c".repeat(64),
    } };
  } });
  await assert.rejects(run(), /interrupted before receipt/);
  await run();
  assert.deepEqual(loops.map(({ wave, parent }) => [wave, parent.epic.repo]),
    [["build", "api"], ["build", "web"], ["build-requests-1", "web"], ["build-answers-1", "api"]]);
  const reads = [...journal.keys()].filter((name) => name.startsWith("board-"));
  assert.deepEqual(reads, ["board-build", "board-build-requests-1", "board-build-answers-1"]);
  assert.deepEqual(fromText(journal.get(reads.at(-1))), []);
  assert.equal(records.get("epic/board/board")[0].seen, true);
  assert.equal(result().disposition, "passed");
  assert.equal(headsOf(result()).web, bases.web);
  // The pair of a loop outlives the wave that only answered a request.
  assert.equal(result().repos.find((r) => r.repo === "web").comparison.description, "Paint blue");
});

test("a branch that the architect of an epic leaves is its own to switch back", async (t) => {
  const { run, result, briefs } = stage(t, "astray", { plans: {
    "plan-1": ({ platform }) => git(platform, "switch", "-qc", "side"),
    "plan-2": ({ platform }) => git(platform, "switch", "-q", "epic/astray"),
  } });
  await run();
  assert.equal(result().disposition, "passed");
  assert.match(briefs.get("plan-2"), /left \S+platform on side\. Switch it back to epic\/astray/);
});

test("a member that somebody moves away while the epic plans pauses it until the folder is back", async (t) => {
  const { api, run, result } = stage(t, "moved");
  const { step } = T3;
  beforeStep("access", () => {
    T3.step = step;
    renameSync(api, `${api}.away`);
  });
  for (let i = 0; i < 2; i++) await assert.rejects(run(), /The folder \S+api is gone\. Put it back there, then resume the run/);
  renameSync(`${api}.away`, api);
  await run();
  assert.equal(result().disposition, "passed");
});

for (const choice of ["stop", "go on"]) test(`a commit that somebody makes after the loop of an epic was cancelled waits for them, and the owner's word ${choice} takes none of it`, async (t) => {
  let own;
  const { api, briefs, run, result } = stage(t, "cut", { loop: ({ path }) => {
    own = commit(path, "feature");
    return { status: "cancelled" };
  } });
  T3.ask = () => Effect.sync(() => {
    if (head(api) === own) git(api, "commit", "--allow-empty", "-qm", "docs: mine");
    return { value: { choice } };
  });
  const said = await run().then(assert.fail, ({ message }) => message);
  assert.match(said, new RegExp(`Expected a clean epic/cut in \\S+api at ${own}, found .*Move your work away, then run t3 workflow resume cut$`));
  assert.deepEqual([briefs.has("summary"), result()], [false, undefined]);
  git(api, "reset", "-q", "--soft", own);
  T3.ask = () => Effect.succeed({ value: { choice } });
  await run().catch(({ message }) => assert.match(message, /owner ended/));
  assert.deepEqual([result().disposition, headsOf(result()).api], [choice === "stop" ? "stopped" : "failed", own]);
});

test("a commit that somebody makes before the epic has looked at what a cancelled loop left waits for them", async (t) => {
  const { api, run, result } = stage(t, "early", { ask: { choice: "stop" }, loop: ({ path }) => (commit(path, "feature"), { status: "cancelled" }) });
  const { step } = T3;
  beforeStep("loop/build/api/left", () => {
    T3.step = step;
    git(api, "commit", "--allow-empty", "-qm", "docs: mine");
  });
  await assert.rejects(run(), /Expected a clean epic\/early in \S+api at \w+, found .*Move your work away/);
  git(api, "reset", "-q", "--soft", "HEAD~");
  await assert.rejects(run(), /owner ended/);
  assert.equal(headsOf(result()).api, head(api));
});

// `mine`: a commit on that other branch, which the person decides about.
for (const [mine, merged] of [[false, false], [true, false], [true, true]])
  test(`a platform whose loop ended on another branch${mine ? " with a commit" : ""} gets more rounds once a person has switched back${merged ? " and merged that" : ""}`, async (t) => {
    const id = `side${+mine}${+merged}`;
    let own;
    const { platform, loops, run, result } = stage(t, id, { jobs: ["platform"], ask: { choice: "more" }, loop: ({ path }) => {
      if (loops.length) return void commit(path, "feature");
      git(path, "switch", "-qc", "side");
      own = mine ? commit(path, "aside") : head(path);
      return { status: "stopped", disposition: "stopped", branch: "side", head: own };
    } });
    await assert.rejects(run(), new RegExp(`The last session in \\S+platform left it on side instead of epic/${id}\\. Switch back to epic/${id}, and merge side there if its commits belong to the work, then run t3 workflow resume ${id}$`));
    git(platform, "switch", "-q", `epic/${id}`);
    if (merged) git(platform, "merge", "-q", "--ff-only", "side");
    await run();
    assert.deepEqual([loops.length, result().disposition], [2, "passed"]);
    assert.equal(git(platform, "log", "--format=%H").includes(own), !mine || merged);
  });

for (const mine of [false, true]) test(`an epic whose loop ended on another branch${mine ? " with a commit" : ""} ends once a person has switched back`, async (t) => {
  const id = `wrong${+mine}`;
  const { api, bases, run, result } = stage(t, id, { ask: { choice: "stop" }, loop: ({ path }) => {
    git(path, "switch", "-qc", "side");
    return { status: "stopped", disposition: "stopped", branch: "side", head: mine ? commit(path, "aside") : head(path) };
  } });
  await assert.rejects(run(), new RegExp(`left it on side instead of epic/${id}`));
  git(api, "switch", "-q", `epic/${id}`);
  await assert.rejects(run(), /owner ended/);
  assert.deepEqual([result().disposition, headsOf(result()).api], ["stopped", bases.api]);
});

test("an epic that passed starts no summary with a file that somebody wrote", async (t) => {
  const { platform, briefs, run, result } = stage(t, "summary");
  const { step } = T3;
  beforeStep("summary/laws", () => {
    T3.step = step;
    write(platform, "mine", "notes");
  });
  await assert.rejects(run(), /Move your work away, then run t3 workflow resume summary/);
  assert.equal(briefs.has("summary"), false);
  rmSync(join(platform, "mine"));
  await run();
  assert.equal(result().disposition, "passed");
});

test("an epic whose own last CI leaves a file in the platform ends as failed, with its summary", async (t) => {
  const { platform, run, result, journal } = stage(t, "ci-log", {
    plans: { "plan-1": ({ platform }) => commit(platform, "engineering/decisions.md", "plan") },
  });
  commit(platform, "t3.json", gate.replace(/if .*fi/, "echo failed > report; exit 42"));
  await run();
  assert.equal(fromText(journal.get("final-ci-platform")).left.dirty, 1);
  assert.equal(result().disposition, "failed");
  assert.match(result().outcome, /failed CI \(exit 42\)/);
});

test("what the summary itself changed in the platform ends the epic as failed, and asks nobody", async (t) => {
  for (const [id, summary, dirty] of [["wrote", ({ platform }) => write(platform, "report", "left by the summary"), 1], ["commits", ({ platform }) => commit(platform, "report"), 0]]) {
    const { platform, run, result } = stage(t, id, { summary });
    await run();
    assert.equal(result().disposition, "failed");
    assert.match(result().outcome, new RegExp(`^not passed: the session of the summary changed \`platform\` \\(\\w+ to ${head(platform)}, ${dirty} uncommitted paths\\)$`));
    assert.equal(headsOf(result()).platform, head(platform));
  }
});

// The architect leaves files at first, the loop of the platform works in turns on a draft, and the last CI goes without the platform.
const long = (t, id) => {
  let turns = 0;
  return stage(t, id, {
    jobs: ["platform", "api"], ask: { choice: "more", reason: "go on" },
    plans: {
      "plan-1": ({ platform }) => { commit(platform, "engineering/decisions.md", "plan"); write(platform, "junk", "x"); },
      "plan-2": ({ platform }) => rmSync(join(platform, "junk")),
    },
    loop: async ({ repo, path }) => {
      if (repo !== "platform") return void commit(path, "feature");
      const last = ++turns === 3;
      if (last) rmSync(join(path, "draft"));
      else write(path, "draft", `turn ${turns}`);
      commit(path, "feature", `turn ${turns}`, ["feature"]);
      return { left: await tree(path).run(), ...(!last && { disposition: "stopped", outcome: "limit" }) };
    },
  });
};
// Nothing of the scouts works in a worktree of the run, and they work side by side.
const SCOUTS = /^(?:laws\/|scout-)/;

test("an epic goes on without a question after a stop at each of its steps", async (t) => {
  const s = long(t, "stops");
  const lost = await stopEach(t, s, async () => (await s.run(), s.result().disposition), /^passed$/, SCOUTS);
  for (const name of ["plan-1/left", "plan-head-2", "loop/build-more-2/platform/result", "summary/left", "result"]) assert.ok(lost.includes(name), name);
});

for (const where of ["platform", "api"]) for (const [what, [make, undo]] of Object.entries(personal))
  test(`an epic waits for a person who ${what} in ${where === "platform" ? "the platform" : "a member"}, before each of its steps, and passes once they take that back`, async (t) => {
    const s = long(t, "person");
    // The played loops look at no worktree as they start, and nothing of the epic does so in a member before the last one has ended.
    const met = await disturbEach(s, async () => (await s.run(), s.result().disposition), [() => make(s[where]), () => undo(s[where], "epic/person")],
      [where === "platform" ? "planning-hints" : "loop/build/api/result", "result"], /^passed$/, /^loop\/|\/(?:idle|left)$/);
    for (const name of ["laws-build-more-1", "accepted-trees", "final-laws", "result"]) assert.ok(met.has(name), name);
  });
