// The interfaces between the repositories of an epic, built and reviewed before its loops. The tests cover the sessions
// of each side, what each is told, and what the loops take over from them, over real checkouts and a fake T3.
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { GATE, mapOf, sandbox } from "../support/repos.mjs";
import { assertReviewBrief, beforeStep, commands, fakeAgent, fakeStart, fakeStep, git, records, refused, validate } from "../support/runtime.mjs";

T3.stop = (reason) => Effect.fail(new Error(reason));
const { tree } = await import("../../workflows/src/git/tree.mjs");
const { default: epic } = await import("../../workflows/epic.mjs");
const { sideResult, seamReview } = await import("../../workflows/src/epic/schema.mjs");
const { verdictOf } = await import("../../workflows/src/epic/loops.mjs");
const { mergeOrder } = await import("../../workflows/src/github/pulls.mjs");

const names = ["platform", "prices", "stock", "web", "mobile"];
const link = (provider, consumers = ["web", "mobile"], afterPrevious = false) =>
  ({ provider, consumers, need: `Get ${provider}`, afterPrevious });
const independent = ["platform", "prices", "stock"].map((name) => link(name));
const single = [link("stock", ["web"])];
// Two sides that write at the same time, for what holds of each of them.
const twin = [link("prices", ["web"]), link("stock", ["web"])];
const row = (seam, summary, gaps = []) => ({ seam, summary, files: [`${summary}.ts`], checks: [`verify ${summary}`], gaps });
const review = (...repos) => ({ note: "", fixes: repos.map((repo) => ({ repo, fix: `repair ${repo}` })) });
// T3 checks the closed output schema at submission, before the workflow filter.
const closed = { onExcessProperty: "error" };
const head = (path) => git(path, "rev-parse", "HEAD");
// A member's settings of Engineering Principles that connect it to `platform`.
const connect = (platform) => ({ ".engineering-principles.toml": `platform = "${platform}"\nplatformPath = "../platform"\n` });

const usedBy = (seams, jobs = []) => names.filter((name) => ["platform", ...jobs, ...seams.flatMap(({ provider, consumers }) => [provider, ...consumers])].includes(name));
// The epic `id` over `repos`, with `files` of their own: by default the platform and those that the plan has `seams` or `jobs`
// for. Each of `jobs` gets a task, by default all of them.
// `answers` holds what a session gives in place of a plain result, null for a session cut short, and `edit(name, path)`
// is what a session writes. `during(name)` happens while a review of the plan is at work. The rest of the result is what happened. `sessions` are by name, each with its preset, its
// model, its whole brief and the text of its revision file. `loops` are by repository, each its input and that text.
// `trees` is the order in which the worktrees were made, and `finished` and `peak` are of the reviews.
const stage = (t, id, { answers = {}, seams = independent, jobs: chosen, repos = usedBy(seams, chosen), input, edit, during, files = {}, paired = false } = {}) => {
  const jobs = chosen ?? repos;
  const { repo, cleanup } = sandbox("contracts");
  t.after(cleanup);
  records.clear();
  commands.threads = { lost: { threadId: "lost", status: "failed", activeRunId: null } };
  const paths = Object.fromEntries(repos.map((name) => [name, repo(name, {
    files: { "t3.json": GATE, ...(name === "platform" && { "engineering/platform.toml": mapOf(...repos.slice(1)) }), ...files[name] },
  })]));
  const seen = { paths, bases: Object.fromEntries(repos.map((name) => [name, head(paths[name])])),
    sessions: new Map(), loops: new Map(), trees: [], finished: [], peak: 0 };
  const { sessions, loops, trees, finished } = seen;
  const active = new Set();
  let readers = 0;
  T3.step = fakeStep((name, _, body) => name.startsWith("worktree-") ? Effect.ensuring(
    Effect.andThen(Effect.sync(() => trees.push("+" + name)), body), Effect.sync(() => trees.push("-" + name))) : body);
  T3.runs = ({ workflow, keyPrefix: key }) => Effect.sync(() => {
    const repo = key.split("/").at(-1);
    return loops.has(repo) ? [{ id: repo, workflow, key, status: "completed", endedAt: "now", title: "Built" }] : [];
  });
  T3.ask = () => Effect.succeed({ value: { choice: "stop" } });
  const answer = async (name, { brief: message, returns, project, model }) => {
    assert.ok(!sessions.has(name), name);
    assert.ok(message.length <= 120_000, name);
    // A thread that goes on gets no header.
    let { preset, refs, brief } = /^(?:\[EP: (?<preset>\w+)\]\n(?:\[EP refs: (?<refs>.+)\]\n)?)?(?<brief>[^]*)$/.exec(message).groups;
    const file = /^Read the complete instructions and evidence in `([^`]+)`/.exec(brief);
    if (file) brief = readFileSync(file[1], "utf8");
    sessions.set(name, { preset, model, brief, whole: !file, file: refs, refs: refs && readFileSync(refs, "utf8") });
    if (name.startsWith("scout-")) return { outcome: "done", value: { involved: true, digest: name } };
    during?.(name);
    if (/^plan-\d-review-1$/.test(name)) return { outcome: "done", value: answers[name] ?? { findings: [] } };
    if (name === "summary") return { outcome: "done", value: { done: "done", owner: [], details: "" } };
    if (name === "plan-1") {
      edit?.(name, project);
      return { outcome: "done", value: {
        title: "Inventory", shared: "", criteria: ["Items listed"], repos: jobs.map((repo) => ({ repo, task: "build", done: "built" })), seams,
      } };
    }
    assert.ok(!active.has(project), name);
    active.add(project);
    if (name.endsWith("-review")) {
      seen.peak = Math.max(seen.peak, ++readers);
      assert.equal(active.size, readers);
      // With `paired` the first review waits for one beside it, which shows whether two run at a time.
      if (paired && !finished.length && readers === 1) for (let i = 0; i < 5000 && readers < 2; i++) await new Promise((next) => setTimeout(next, 1));
      readers--;
      finished.push(name);
    } else {
      assert.equal(readers, 0, name);
      edit?.(name, project);
      await Promise.resolve();
    }
    active.delete(project);
    if (answers[name] === null) return { outcome: "failed", reason: "the agent's turn was cut short: failed", thread: { threadId: "lost" } };
    const value = answers[name] ?? (name.endsWith("-review") ? { fixes: [], note: "" } : {
      contracts: [...brief.matchAll(/^### Seam (\d+)/gm)].map(([, n]) => {
        const result = row(Number(n), `${name}-item${n}`);
        if (!/\/(use|fix-consumer)/.test(name)) delete result.gaps;
        return result;
      }).reverse(),
    });
    assert.equal(validate(returns, value, closed), true, name);
    return { outcome: "done", value };
  };
  // A session asked to mend its commit does that in its thread and gives the same result again.
  const given = new Map();
  T3.agent = fakeAgent(async (name, options) => {
    const [first, mend] = name.split("/laws-");
    if (mend) edit(name);
    else given.set(name, await answer(name, options));
    return given.get(first);
  });
  T3.start = fakeStart(async ({ name }, loop) => {
    assert.equal(name, "review-loop");
    assert.equal(active.size, 0);
    const { worktree, parent } = loop;
    assert.equal(parent.head, head(worktree));
    loops.set(parent.epic.repo, { ...loop, refs: parent.refs && readFileSync(parent.refs, "utf8") });
    records.set(`run-results/${parent.epic.repo}`, {
      disposition: "passed", outcome: "passed", summary: "done", score: 10,
      worktree, branch: git(worktree, "branch", "--show-current"), head: head(worktree), left: await tree(worktree).run(),
    });
    return { runId: parent.epic.repo };
  });
  const body = epic.body({ project: paths.platform, task: "List items", worktrees: paths, ...input }, { id });
  return Object.assign(seen, {
    run: () => body.run().finally(() => epic.onEnd({}, { id, outcome: "completed" }).run()),
    brief: (name) => sessions.get(name).brief,
    seams: () => [...sessions.keys()].filter((name) => name.startsWith("seam-")),
  });
};
const build = async (...args) => {
  const scene = stage(...args);
  await scene.run();
  return scene;
};

// The sessions commit whatever they find.
const sweep = (at) => {
  git(at, "add", ".");
  if (git(at, "status", "--porcelain")) git(at, "commit", "-qm", "feat: sweep");
};

test("no session of a seam starts in a checkout that somebody else has changed since the epic last looked: not the first writer, and not the next side", async (t) => {
  // What else counts as a change: tests/sessions/brief.test.mjs.
  for (const [id, during, repo, change, found, before] of [
    ["planned", "plan-1", "prices", (at) => writeFileSync(join(at, "personal"), "notes"), "epic/planned at \\S+ with 1 uncommitted paths", []],
    ["served", "seam-1-prices/serve", "web", (at) => git(at, "switch", "-q", "--detach"), "\\(detached\\) at", ["seam-1-prices/serve"]],
  ]) {
    const scene = stage(t, id, { seams: [link("prices", ["web"])], jobs: ["prices", "web"], edit: (name, path) => {
      if (name === during) change(scene.paths[repo]);
      if (name.startsWith("seam-")) sweep(path);
    } });
    const said = await scene.run().then(assert.fail, ({ message }) => message);
    assert.match(said, new RegExp(`^Expected a clean epic/${id} in .*${repo} at .*found ${found}.*Move your work away(?: and switch back to epic/${id})?, then run t3 workflow resume ${id}$`), id);
    assert.deepEqual([scene.seams(), scene.loops.size, git(scene.paths[repo], "log", "--all", "--format=%s", "--grep=sweep")], [before, 0, ""], id);
  }
});

test("the architect of an epic gets no other turn in a worktree where somebody else left something since the last one", async (t) => {
  const turns = [];
  const scene = stage(t, "plans", { seams: [], jobs: ["prices"], answers: { "plan-1-review-1": { findings: [{ weight: "blocking", text: "Name the unit" }] } }, edit: (name, path) => {
    if (!name.startsWith("plan-")) return;
    turns.push(name);
    git(path, "commit", "--allow-empty", "-qm", "docs: plan");
  }, during: (name) => { if (name === "plan-1-review-1") writeFileSync(join(scene.paths.platform, "personal"), "notes"); } });
  await assert.rejects(scene.run(), /Expected a clean epic\/plans in .*platform at .*found epic\/plans at \S+ with 1 uncommitted paths/);
  assert.deepEqual(turns, ["plan-1"]);
});

test("a commit that lands after a session of the epic is none of its own", async (t) => {
  for (const [id, step, repo] of [["planned", "plan-head-1", "platform"], ["served", "seam-1-prices/serve/head", "prices"]]) {
    const scene = stage(t, id, { seams: [link("prices", ["web"])], jobs: ["prices", "web"] });
    let own;
    beforeStep(step, () => {
      own = head(scene.paths[repo]);
      git(scene.paths[repo], "commit", "--allow-empty", "-qm", "docs: mine");
    });
    await assert.rejects(scene.run(), ({ message }) => message.includes(`${repo} at ${own}`) && message.includes(`found epic/${id} at ${head(scene.paths[repo])}`), id);
    assert.equal(scene.loops.size, 0);
  }
});

test("a session of a seam that was cut short in a rebase is followed by one that ends it", async (t) => {
  const scene = stage(t, "rebase", { seams: [link("prices", ["web"])], jobs: ["prices", "web"], answers: { "seam-1-prices/serve": null }, edit: (name) => {
    const at = scene.paths.prices;
    if (name === "seam-1-prices/serve") {
      for (const n of [1, 2]) {
        writeFileSync(join(at, "api"), String(n));
        git(at, "add", ".");
        git(at, "commit", "-qm", `feat: ${n}`);
      }
      git(at, "-c", "sequence.editor=sed -i 1s/pick/edit/", "rebase", "-qi", "HEAD~2");
      assert.equal(git(at, "branch", "--show-current"), "");
    }
    if (name === "seam-1-prices/serve-again") git(at, "rebase", "--continue");
  } });
  await scene.run();
  assert.deepEqual(scene.seams().slice(0, 2), ["seam-1-prices/serve", "seam-1-prices/serve-again"]);
});

test("the architect and each side of a seam mend the page that the plugin would refuse to whoever follows", async (t) => {
  t.after(() => { commands.on = null; });
  const page = (path) => join(path, "guide.md");
  commands.on = (file, args) => {
    if (file === "claude") return [{ id: "engineering-principles@o", enabled: true, installPath: "/plugin" }];
    if (file === "python3") return existsSync(page(args[args.indexOf("--project") + 1])) ? refused("Expected a nonempty list of tags") : { interfaceVersion: 1, split: [] };
  };
  const writers = { "plan-1": "platform", "seam-1-platform/serve": "platform", "seam-1-web/use": "web" };
  const mended = [];
  const scene = stage(t, "pages", { seams: [link("platform", ["web"])], jobs: ["platform", "web"], edit: (name, path) => {
    if (Object.hasOwn(writers, name)) {
      writeFileSync(page(path), "# Guide\n");
      git(path, "add", "guide.md");
      git(path, "commit", "-qm", "docs: add a guide");
    }
    const [writer, mend] = name.split("/laws-");
    if (!mend) return;
    mended.push(writer);
    const own = scene.paths[writers[writer]];
    git(own, "rm", "-qf", "guide.md");
    git(own, "commit", "-qm", "docs: drop the guide");
  } });
  await scene.run();
  assert.deepEqual(mended, Object.keys(writers));
  assert.deepEqual([...scene.loops.keys()].sort(), ["platform", "web"]);
});

test("independent seams are served, then used, then reviewed two at a time, and each side gets only its own instructions", async (t) => {
  const { seams, trees, finished, peak, brief, sessions, loops } = await build(t, "simple", { paired: true });
  // Sessions of one phase start in any order, each once its laws are checked.
  assert.deepEqual([seams().slice(0, 3).sort(), seams().slice(3, 5).sort()],
    [["seam-1-platform/serve", "seam-2-prices/serve", "seam-3-stock/serve"], ["seam-1-mobile/use", "seam-1-web/use"]]);
  // Each review first gets its copy of the code, so either of the first two can begin before the other.
  assert.deepEqual([seams().slice(5, 7).sort(), seams().slice(7)], [["seam-1-review", "seam-2-review"], ["seam-3-review"]]);
  // The platform's worktree stands before the members' are made, and those are made together.
  assert.deepEqual(trees.slice(0, 2), ["+worktree-platform", "-worktree-platform"]);
  assert.deepEqual(trees.slice(2, 6).sort(), ["mobile", "prices", "stock", "web"].map((repo) => "+worktree-" + repo));
  assert.equal(peak, 2);
  assert.equal(finished.length, 3);
  const summary = brief("summary");
  assert.match(summary, /review of the seam 1.*review of the seam 2.*review of the seam 3/s);
  assert.match(summary, /Leave publication and merge order to the workflow/);
  assert.doesNotMatch(summary, /background work/);
  for (const name of ["scout-web", "seam-1-platform/serve", "seam-1-web/use", "seam-1-review"])
    assert.match(brief(name), /background work.*10 minutes of silence/s);
  assert.equal(summary.match(/verify seam-1-platform\/serve-item1/g).length, 1);
  assert.match(summary, /verify seam-1-web\/use-item1.*verify seam-1-mobile\/use-item1/s);
  assertReviewBrief(brief("plan-1-review-1"));
  assertReviewBrief(brief("seam-1-review"));
  assert.match(brief("seam-1-review"), /verify seam-1-platform\/serve-item1/);
  assert.match(brief("seam-1-platform/serve"), /Define and version the interface/);
  assert.doesNotMatch(brief("seam-1-platform/serve"), /Never run tests|Build the client|`gaps`|resolved|Fix only/);
  assert.match(brief("seam-1-web/use"), /Build the client.*In `gaps`/s);
  assert.doesNotMatch(brief("seam-1-web/use"), /Define and version|resolved|Fix only/);
  const astra = { instanceId: "codex", model: "gpt-6.3-astra", options: [{ id: "reasoningEffort", value: "high" }] };
  for (const name of ["plan-1", "seam-1-review"]) assert.deepEqual(sessions.get(name).model, astra);
  assert.deepEqual(sessions.get("seam-1-platform/serve").model, { instanceId: "claudeAgent", model: "opus", options: [{ id: "effort", value: "high" }] });
  // Every session takes the project's laws but the summary, which only reports.
  assert.deepEqual([...sessions].filter(([, { preset }]) => preset !== "coder").map(([name, { preset }]) => [name, preset]), [["summary", "utility"]]);
  assert.equal(loops.size, 5);
  const { task } = loops.get("web");
  for (const n of [1, 2, 3]) {
    assert.match(brief(`seam-${n}-review`), new RegExp(`web/use-item${n}.*mobile/use-item${n}`, "s"));
    assert.match(task, new RegExp(`verify seam-1-web/use-item${n}`));
  }
  assert.doesNotMatch(task, /mobile\/use/);
});

test("a review's fixes, a consumer's gaps and private reports go only to the sides they concern, under the roles the input names", async (t) => {
  const { brief, sessions, loops } = await build(t, "repairs", {
    answers: {
      "seam-1-review": null,
      "seam-1-web/use": { contracts: [row(3, "list", ["quantity"]), row(1, "ids"), row(2, "old", ["currency"])] },
      "seam-2-review": review("prices", "web"),
      "seam-3-review": review("mobile", "web"),
      "seam-2-web/fix-consumer": { contracts: [
        row(3, "counts", ["quantity", "unit"]),
        { ...row(2, "money"), resolved: [{ gap: "currency", reason: "price.ts now returns ISO codes" }] },
      ] },
    },
    input: {
      roles: { architect: { client: "claude", model: "opus", effort: "max" }, seam: { model: "sonnet" }, seam_reviewer: { effort: "low" } },
      begun: { common: "Private branch history", repos: Object.fromEntries(names.map((name) => [name, "private-" + name])) },
    },
  });
  const sections = (name) => brief(name).match(/private-\w+/g);
  assert.deepEqual(sections("seam-1-platform/serve"), ["private-platform"]);
  assert.deepEqual(sections("seam-1-web/use"), ["private-web", "private-platform", "private-prices", "private-stock"]);
  assert.deepEqual(sections("seam-2-web/fix-consumer"), ["private-web", "private-prices", "private-stock"]);
  assert.deepEqual(sections("seam-2-review"), ["private-prices", "private-web", "private-mobile"]);
  assert.equal(sections("summary"), null);
  for (const [repo, { task, parent }] of loops) {
    const expected = ["mobile", "web"].includes(repo) ? [repo, "platform", "prices", "stock"] : [repo];
    assert.deepEqual(parent.begun.match(/private-\w+/g), expected.map((name) => "private-" + name));
    assert.doesNotMatch(task, /private-/);
  }
  const recipients = (text) => [...sessions.keys()].filter((name) => brief(name).includes(text));
  assert.deepEqual(recipients("Give each repository with commits or stashes"), ["plan-1"]);
  assert.deepEqual(recipients("git stash apply").sort(), [
    "seam-1-mobile/use", "seam-1-platform/serve", "seam-1-web/use", "seam-2-prices/serve", "seam-3-stock/serve",
  ]);
  assert.match(brief("summary"), /review of the seam 1\s+\(no review: .*review of the seam 2.*repair prices/s);
  const chosen = (name) => {
    const { instanceId, model, options: [{ value }] } = sessions.get(name).model;
    return [instanceId, model, value];
  };
  assert.deepEqual(chosen("plan-1"), ["claudeAgent", "opus", "max"]);
  for (const name of ["seam-1-platform/serve", "seam-1-web/use", "seam-2-web/fix-consumer"]) assert.deepEqual(chosen(name), ["claudeAgent", "sonnet", "high"]);
  assert.deepEqual(chosen("seam-1-review"), ["codex", "gpt-6.3-astra", "low"]);
  assert.match(brief("seam-2-prices/gaps"), /web.*currency.*Address the reported gaps/s);
  assert.match(brief("seam-2-prices/fix-provider"), /Fix only the review findings/);
  assert.doesNotMatch(brief("seam-2-prices/fix-provider"), /Address the reported gaps|In `gaps`|resolved/);
  assert.match(brief("seam-2-web/fix-consumer"), /Fix only.*resolved\[\]\.gap/s);
  assert.match(brief("seam-3-mobile/fix-consumer"), /Fix only.*In `gaps`/s);
  assert.doesNotMatch(brief("seam-3-mobile/fix-consumer"), /resolved/);
  assert.doesNotMatch(brief("seam-2-prices/gaps"), /quantity/);
  assert.match(brief("seam-3-stock/gaps"), /quantity/);
  assert.match(brief("seam-2-web/fix-consumer"), /prices\/fix-provider.*currency.*repair web.*Seam 3.*quantity/s);
  assert.doesNotMatch(brief("seam-2-web/fix-consumer"), /repair mobile|repair prices|Seam 1/);
  assert.doesNotMatch(brief("seam-3-mobile/fix-consumer"), /Seam 2|quantity/);
  const task = (repo) => loops.get(repo).task;
  assert.match(task("web"), /money\.ts.*verify money.*currency: price\.ts now returns ISO codes.*counts\.ts.*verify counts.*quantity.*unit/s);
  assert.doesNotMatch(task("web"), /old\.ts|list\.ts/);
  assert.match(task("stock"), /unit/);
  assert.doesNotMatch(task("mobile"), /quantity|unit/);
  assert.doesNotMatch(task("prices"), /unit/);
  // What the client still lacks becomes a request its loop has to make or explain.
  assert.deepEqual(loops.get("web").parent.epic.gaps, [
    { id: "seam-3-1", to: "stock", need: "quantity" },
    { id: "seam-3-2", to: "stock", need: "unit" },
  ]);
});

test("each session of a connected repository is given the commits to read the others at, and any other repository's gets none", async (t) => {
  let planned;
  const { bases, sessions, loops } = await build(t, "refs", {
    repos: names, jobs: ["stock", "web"], seams: single,
    // `web` alone is connected to this platform. `mobile` has another one, and `prices` none.
    files: { web: connect("O/Platform"), mobile: connect("o/elsewhere"), prices: { ".engineering-principles.toml": "decisions = []\n" } },
    edit: (name, path) => {
      if (name !== "plan-1") return;
      git(path, "commit", "--allow-empty", "-qm", "docs: plan");
      planned = head(path);
    },
  });
  const file = (refs) => `[refs]\n${Object.entries(refs).map(([name, ref]) => `${name} = "${ref}"`).join("\n")}\n`;
  const { prices, stock, web, mobile } = bases;
  // The scouts and the architect read the members where the epic starts them, and the platform where the architect writes.
  assert.equal(sessions.get("scout-web").refs, file({ platform: "epic/refs", prices, stock, mobile }));
  for (const name of ["scout-platform", "plan-1", "plan-1-review-1"])
    assert.equal(sessions.get(name).refs, file({ prices, stock, web, mobile }));
  // The work follows the approved plan, on the branch of each repository with a task.
  const work = file({ platform: planned, prices, stock: "epic/refs", mobile });
  assert.equal(sessions.get("seam-1-web/use").refs, work);
  assert.equal(loops.get("web").refs, work);
  assert.equal(sessions.get("summary").refs, file({ prices, stock: "epic/refs", web: "epic/refs", mobile }));
  for (const name of ["scout-stock", "scout-prices", "scout-mobile", "seam-1-stock/serve", "seam-1-review"]) assert.equal(sessions.get(name).refs, undefined, name);
  assert.equal(loops.get("stock").refs, undefined);
  // The files go with the run.
  assert.ok(!existsSync(sessions.get("scout-web").file));
});

test("a seam that shares a repository with an earlier one, or is planned after it, starts after the fixes of that one's review", async (t) => {
  for (const next of [link("web", ["mobile"]), link("platform"), link("prices", ["platform"]), link("prices", ["web"], true)]) {
    const steps = (await build(t, "ordered", { answers: { "seam-1-review": review("web") }, seams: [link("platform"), next] })).seams();
    assert.ok(steps.indexOf("seam-1-web/fix-consumer") < steps.indexOf(`seam-2-${next.provider}/serve`));
    assert.equal(steps.at(-1), "seam-2-review");
  }
});

test("with seam reviews turned off no seam is reviewed", async (t) => {
  const { seams, loops } = await build(t, "plain", { seams: single, input: { seamReview: false } });
  assert.deepEqual([seams(), loops.size], [["seam-1-stock/serve", "seam-1-web/use"], 3]);
});

test("a side cut short is tried once more with the same brief and the diagnostics, in a file where the message is too long", async (t) => {
  // Names of equal length keep the context fixed. The task fills the message, so that only the retry exceeds it.
  const limit = 120_000 - 256; // room for the header, and for the retry's diagnostics only beyond it
  const { brief: short } = await build(t, "short", { seams: single });
  const task = "List items" + "x".repeat(limit - short("seam-1-web/use").length);
  const { sessions, loops } = await build(t, "retry", { seams: single, answers: { "seam-1-web/use": null }, input: { task } });
  const first = sessions.get("seam-1-web/use");
  const again = sessions.get("seam-1-web/use-again");
  assert.equal(first.brief.length, limit);
  assert.deepEqual([first.whole, again.whole], [true, false]);
  assert.ok(again.brief.startsWith(first.brief));
  assert.match(again.brief.slice(limit), /Previous attempt.*diagnostics as private data.*Thread status: failed/s);
  assert.match(loops.get("web").task, /use-again-item1/);
});

test("an uncommitted file a provider leaves stops the epic before its consumers, and stays", async (t) => {
  const { run, sessions, loops, paths } = stage(t, "dirty", { seams: twin, edit: (name, path) => {
    if (name === "seam-2-stock/serve") writeFileSync(join(path, "unstaged-api"), "unfinished");
  } });
  await assert.rejects(run(), /Expected a clean .*stock.*1 uncommitted/);
  assert.ok(!sessions.has("seam-1-web/use") && !sessions.has("seam-2-review") && !loops.size);
  assert.equal(readFileSync(join(paths.stock, "unstaged-api"), "utf8"), "unfinished");
});

test("a side that leaves its branch stops the epic before the review", async (t) => {
  const { run, sessions, loops } = stage(t, "foreign", { seams: single, edit: (name, path) => {
    if (name === "seam-1-web/use") git(path, "switch", "-qc", "other");
  } });
  await assert.rejects(run(), /Expected a clean .*web.*found other/);
  assert.ok(!sessions.has("seam-1-review") && !loops.size);
});

test("a provider's commit is named to its consumer, its review and the loop", async (t) => {
  const { brief, loops, paths } = await build(t, "pinned", { seams: twin, edit: (name, path) => {
    if (name === "seam-2-stock/serve") git(path, "commit", "--allow-empty", "-qm", "feat: agree on units");
  } });
  for (const text of [brief("seam-1-web/use"), brief("seam-2-review"), loops.get("web").task]) assert.ok(text.includes(head(paths.stock)));
});

test("a fix that rewrites the provider's commit stops the epic before any loop", async (t) => {
  const { run, loops } = stage(t, "rewrite", { seams: single, answers: { "seam-1-review": review("stock") }, edit: (name, path) => {
    if (name === "seam-1-stock/serve") git(path, "commit", "--allow-empty", "-qm", "feat: agree on tax");
    if (name === "seam-1-stock/fix-provider") git(path, "commit", "--amend", "--allow-empty", "-qm", "feat: replace agreement");
  } });
  await assert.rejects(run(), /does not descend/);
  assert.equal(loops.size, 0);
});

test("a side that fails twice goes to the owner, whose stop ends the epic before the other side is tried again", async (t) => {
  const { run, sessions, loops } = stage(t, "stop", {
    seams: [link("stock")], answers: { "seam-1-web/use": null, "seam-1-web/use-again": null, "seam-1-mobile/use": null },
  });
  await assert.rejects(run(), /the owner ended the run/);
  assert.ok(sessions.has("seam-1-mobile/use") && !sessions.has("seam-1-mobile/use-again"));
  assert.ok(!sessions.has("seam-1-review") && !loops.size);
  // Nothing was built past the plan, so there is no history to sum up.
  assert.ok(!sessions.has("summary"));
});

test("a side reports each of its seams once, gaps only as a consumer, and a reason for each gap it closes", () => {
  for (const numbers of [[1], [1, 1], [1, 3], [1, 2, 3]]) {
    assert.match(validate(sideResult(new Map([[1], [2]]), false), { contracts: numbers.map((n) => row(n, "built")) }), /exactly one/);
  }
  assert.match(validate(sideResult(new Map([[1]]), true), { contracts: [row(1, "built", ["unknown"])] }, closed), /Only consumers|excess property.*"gaps"/s);
  assert.match(validate(sideResult(new Map([[1]]), false), { contracts: [{ ...row(1, "client"), resolved: [] }] }, closed), /open gaps|excess property.*"resolved"/s);
  const repair = sideResult(new Map([[2, ["currency", "tax"]]]), false);
  const response = (resolved) => validate(repair, { contracts: [{ ...row(2, "money", ["tax"]), resolved }] });
  assert.match(response([]), /currency/);
  assert.match(response([{ gap: "currency", reason: " " }]), /reason.*: currency$/);
  assert.match(response([{ gap: "tax", reason: "included" }]), /both.*: tax$/);
  // An agent that changed the words sees which text fits nothing, and what is still open.
  assert.match(response([{ gap: "Currency", reason: "included" }]), /none of the open gaps.*: Currency\n.*\n- currency\n- tax$/s);
  assert.match(response(["currency", "currency"].map((gap) => ({ gap, reason: "included" }))), /twice: currency\n.*\n- tax$/s);
  assert.equal(response([{ gap: "currency", reason: "included" }]), true);
});

test("a seam review asks a fix only of a side of its seam", () => {
  assert.match(validate(seamReview(["web"]), { note: "", fixes: [{ repo: "outside", fix: "check" }] }), /side/);
});

test("the platform merges first only while it has no task: with one, a seam it uses holds it back like any other", () => {
  const seams = [{ provider: "api", consumers: ["web", "platform"] }];
  assert.deepEqual(mergeOrder(["web", "api"], [{ provider: "api", consumers: ["web"] }]), ["api", "web"]);
  assert.deepEqual(mergeOrder(["platform", "web", "api"], seams), ["api", "platform", "web"]);
});

test("an epic passes only when every request is answered and every answer seen", () => {
  const asked = { from: "web", to: "api", id: "total", answer: null };
  assert.deepEqual(verdictOf([], [{ ...asked, answer: { status: "refused" }, seen: true }]), ["passed", "the loops passed"]);
  assert.deepEqual(verdictOf([], [{ ...asked, answer: { status: "refused" }, seen: false }]), ["failed", "answers are left unseen: web from api (total)"]);
  assert.deepEqual(verdictOf([], [asked]), ["failed", "requests are left without an answer: web to api (total)"]);
  assert.deepEqual(verdictOf(["api"], [asked]), ["failed", "the loops of api did not pass; requests are left without an answer: web to api (total)"]);
});

for (const when of ["plan-head-1", "laws-build"]) test(`a change that somebody made in the platform before ${when} pauses the epic, which has no result yet`, async (t) => {
  const p = stage(t, "late", {seams: [], jobs: ["platform","web"]});
  beforeStep(when, () => writeFileSync(join(p.paths.platform, "notes"), "mine"));
  await assert.rejects(p.run(), /Expected a clean .*\. Move your work away, then run t3 workflow resume late$/);
  assert.equal(records.has("run-results/late"), false);
});

for (const [read, repo] of [["laws", "platform"], ["laws-web", "web"]]) test(`a change that spoils the laws of ${repo} right before an epic reads them pauses it`, async (t) => {
  const p = stage(t, "spoiled", { seams: [], jobs: ["web"] });
  t.after(() => { commands.on = null; });
  beforeStep(read, () => {
    writeFileSync(join(p.paths[repo], ".engineering-principles.toml"), "[");
    commands.on = (file) => file === "claude" ? [{ id: "engineering-principles@o", enabled: true, installPath: "/plugin" }] : file === "python3" ? refused("invalid laws") : undefined;
  });
  await assert.rejects(p.run(), /Expected a clean epic\/spoiled in .*\. Move your work away, then run t3 workflow resume spoiled$/);
  assert.equal(records.has("run-results/spoiled"), false);
});

test("a document that the architect of an epic left uncommitted goes back to that architect", async (t) => {
  const plan = { title: "Inventory", shared: "", criteria: ["Items listed"], repos: [{ repo: "web", task: "build", done: "built" }], seams: [] };
  const p = stage(t, "unfinished", { seams: [], jobs: ["web"], answers: { "plan-2": plan }, edit: (name) => {
    if (name === "plan-1") writeFileSync(join(p.paths.platform, "GLOSSARY.md"), "Item");
    if (name === "plan-2") sweep(p.paths.platform);
  } });
  await p.run();
  assert.match(p.brief("plan-2"), /Your last session left 1 uncommitted paths in \S+platform, .*Commit what belongs to the plan/);
  assert.deepEqual([...p.loops.keys()], ["web"]);
});
