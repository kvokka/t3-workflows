// The scene of an epic whose repositories share interfaces, over real checkouts and a played T3, for the tests of tests/epic/seams.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mapOf, GATE, sandbox } from "./repos.mjs";
import { commands, fakeAgent, fakeStart, fakeStep, git, records, validate } from "./runtime.mjs";

T3.stop = (reason) => Effect.fail(new Error(reason));
const { tree } = await import("../../workflows/src/git/tree.mjs");
const { default: epic } = await import("../../workflows/epic.mjs");

export const names = ["platform", "prices", "stock", "web", "mobile"];
export const link = (provider, consumers = ["web", "mobile"], afterPrevious = false) =>
  ({ provider, consumers, need: `Get ${provider}`, afterPrevious });
const independent = ["platform", "prices", "stock"].map((name) => link(name));
export const single = [link("stock", ["web"])];
// Two sides that write at the same time, for what holds of each of them.
export const twin = [link("prices", ["web"]), link("stock", ["web"])];
export const row = (seam, summary, gaps = []) => ({ seam, summary, files: [`${summary}.ts`], checks: [`verify ${summary}`], gaps });
export const review = (...repos) => ({ note: "", fixes: repos.map((repo) => ({ repo, fix: `repair ${repo}` })) });
// T3 checks the closed output schema at submission, before the workflow filter.
export const closed = { onExcessProperty: "error" };
export const head = (path) => git(path, "rev-parse", "HEAD");
// A member's settings of Engineering Principles that connect it to `platform`.
export const connect = (platform) => ({ ".engineering-principles.toml": `platform = "${platform}"\nplatformPath = "../platform"\n` });

const usedBy = (seams, jobs = []) => names.filter((name) => ["platform", ...jobs, ...seams.flatMap(({ provider, consumers }) => [provider, ...consumers])].includes(name));
// The epic `id` over `repos`, with `files` of their own: by default the platform and those that the plan has `seams` or `jobs`
// for. Each of `jobs` gets a task, by default all of them.
// `answers` holds what a session gives in place of a plain result, null for a session cut short, and `edit(name, path)`
// is what a session writes. `during(name)` happens while a review of the plan is at work. The rest of the result is what happened. `sessions` are by name, each with its preset, its
// model, its whole brief and the text of its revision file. `loops` are by repository, each its input and that text.
// `trees` is the order in which the worktrees were made, and `finished` and `peak` are of the reviews.
export const stage = (t, id, { answers = {}, seams = independent, jobs: chosen, repos = usedBy(seams, chosen), input, edit, during, files = {}, paired = false } = {}) => {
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
export const build = async (...args) => {
  const scene = stage(...args);
  await scene.run();
  return scene;
};
