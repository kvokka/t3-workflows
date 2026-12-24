// Exercise the actual plan, seam briefs and loop inputs with disposable checkouts and fake T3.
import assert from "node:assert/strict";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { fakeAgent, fakeStart, assertReviewBrief, fakeStep, git, records, validate } from "../support/runtime.mjs";
import { GATE, sandbox } from "../support/repos.mjs";

const { dir: tmp, repo, cleanup } = sandbox("contracts");
after(cleanup);
process.env.TMPDIR = tmp;
const custom = (model) => ({ instanceId: "local", model });
const names = ["root", "prices", "stock", "web", "mobile"];
const map = JSON.stringify({
  repos: Object.fromEntries(names.map((n) => [n, { path: n === "root" ? "." : `../${n}`, about: n, coder: n === "web" ? custom("web") : undefined }])),
});
const worktrees = Object.fromEntries(names.map((name) => [name, repo(name, { files: { "t3.json": GATE, ...(name === "root" && { "epic.json": map }) } })]));
const root = worktrees.root;
const repos = names.map((repo) => ({ repo, task: "build", done: "built", rules: [] }));
const link = (provider, consumers = ["web", "mobile"], afterPrevious = false) =>
  ({ provider, consumers, need: `Get ${provider}`, afterPrevious });
const independent = ["root", "prices", "stock"].map((name) => link(name));
const plan = { title: "Inventory", root: "", criteria: ["Items listed"], repos, seams: independent };
// T3 checks the closed output schema at submission, before the workflow filter.
const closed = { onExcessProperty: "error" };
const briefs = new Map();
const models = new Map();
const loops = new Map();
const active = new Set();
const finished = [];
const trees = [];
let readers = 0;
let peak;
let answers, write;
const row = (seam, summary, gaps = []) => ({ seam, summary, files: [`${summary}.ts`], checks: [`verify ${summary}`], gaps });
const { step } = T3;
Object.assign(T3, {
  step: fakeStep((name, opts, body) => {
    if (name.endsWith("/stopped")) return Effect.succeed(null);
    if (name.startsWith("worktree-")) return Effect.ensuring(
      Effect.andThen(Effect.sync(() => trees.push("+" + name)), step(name, opts, body)), Effect.sync(() => trees.push("-" + name)));
    if (name.includes("/diagnosis-")) return Effect.succeed({ dead: true, details: "failed" });
    return step(name, opts, body);
  }),
  runs: ({ workflow, keyPrefix: key }) => Effect.sync(() => {
    const id = key.split("/").at(-1);
    return loops.has(id) ? [{ id, workflow, key, status: "completed", endedAt: "now", title: "Built" }] : [];
  }),
  ask: () => Effect.succeed({ value: { choice: "stop" } }),
  stop: (reason) => Effect.fail(new Error(reason)),
  agent: fakeAgent(async (name, { brief, returns, project, model }) => {
    assert.ok(!briefs.has(name), name);
    assert.ok(brief.length <= 120_000, name);
    const file = /^Read the complete instructions and evidence in `([^`]+)`/.exec(brief);
    if (file) {
      brief = readFileSync(file[1], "utf8");
      assert.ok(brief.length > 120_000, name);
    }
    briefs.set(name, brief);
    models.set(name, model);
    if (name.startsWith("scout-")) return { outcome: "done", value: { involved: true, digest: name } };
    if (name === "plan-1-review-1") return { outcome: "done", value: { findings: [] } };
    if (name === "plan-1") return { outcome: "done", value: plan };
    if (name === "summary") return { outcome: "done", value: { done: "done", owner: [], details: "" } };
    assert.ok(!active.has(project), name);
    active.add(project);
    if (name.endsWith("-review")) {
      peak = Math.max(peak, ++readers);
      assert.equal(active.size, readers);
      if (name === "seam-1-review") await new Promise(setImmediate);
      else await Promise.resolve();
      readers--;
      finished.push(name);
    } else {
      assert.equal(readers, 0, name);
      write?.(name, project);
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
  }),
  start: fakeStart(({ name }, { epic, task, worktree, begun }) => {
    assert.equal(name, "review-loop");
    assert.equal(active.size, 0);
    const head = git(worktree, "rev-parse", "HEAD");
    assert.equal(epic.head, head);
    assert.doesNotMatch(epic.rules, /git clone --shared|Export EPIC_ROOT/);
    loops.set(epic.repo, task);
    if (begun) {
      const expected = ["mobile", "web"].includes(epic.repo) ? [epic.repo, "root", "prices", "stock"] : [epic.repo];
      assert.deepEqual(begun.match(/private-\w+/g), expected.map((repo) => "private-" + repo));
      assert.doesNotMatch(task, /private-/);
    }
    if (epic.id === "repairs" && epic.repo === "web")
      assert.deepEqual(epic.gaps, [
        { id: "seam-3-1", to: "stock", need: "quantity" },
        { id: "seam-3-2", to: "stock", need: "unit" },
      ]);
    records.set(`run-results/${epic.repo}`, {
      disposition: "passed", outcome: "passed", summary: "done", score: 10,
      worktree, branch: git(worktree, "branch", "--show-current"), head, rootHead: epic.rootHead,
    });
    return { runId: epic.repo };
  }),
});
const { default: epic } = await import("../../workflows/epic.mjs");
const { sideResult, seamReview } = await import("../../workflows/src/epic/schema.mjs");
const { verdictOf } = await import("../../workflows/src/epic/loops.mjs");
const { mergeOrder } = await import("../../workflows/src/github/github.mjs");
const request = "List items";
const review = (...repos) => ({ note: "", fixes: repos.map((repo) => ({ repo, fix: `repair ${repo}` })) });
const build = async (id, given = {}, seams = independent, input = {}, edit) => {
  models.clear();
  briefs.clear();
  loops.clear();
  finished.length = 0;
  peak = 0;
  answers = given;
  write = edit;
  plan.seams = seams;
  try {
    await epic.body({ root, task: request, worktrees, ...input }, { id }).run();
  } finally {
    await epic.onEnd({}, { id, outcome: "completed" }).run();
  }
  return [...briefs.keys()].filter((name) => name.startsWith("seam-"));
};

test("independent seams are served, then used, then reviewed two at a time, and each side gets only its own instructions", async () => {
  assert.deepEqual(await build("simple"), [
    "seam-1-root/serve", "seam-2-prices/serve", "seam-3-stock/serve",
    "seam-1-web/use", "seam-1-mobile/use", "seam-1-review", "seam-2-review", "seam-3-review",
  ]);
  // The root's worktree stands before the members' are made, and those are made together.
  assert.deepEqual(trees.slice(0, 2), ["+worktree-root", "-worktree-root"]);
  assert.deepEqual(trees.slice(2, 6).sort(), ["mobile", "prices", "stock", "web"].map((repo) => "+worktree-" + repo));
  assert.equal(peak, 2);
  assert.deepEqual(finished, ["seam-2-review", "seam-3-review", "seam-1-review"]);
  assert.match(briefs.get("summary"), /review of the seam 1.*review of the seam 2.*review of the seam 3/s);
  const summary = briefs.get("summary");
  assert.match(summary, /Leave publication and merge order to the workflow/);
  assert.doesNotMatch(summary, /order to merge|background work|12,000/);
  for (const name of ["scout-web", "seam-1-root/serve", "seam-1-web/use", "seam-1-review"]) {
    assert.match(briefs.get(name), /background work.*10 minutes of silence/s);
    assert.doesNotMatch(briefs.get(name), /12,000/);
  }
  assert.equal(summary.match(/verify seam-1-root\/serve-item1/g).length, 1);
  assert.match(summary, /verify seam-1-web\/use-item1.*verify seam-1-mobile\/use-item1/s);
  const { SEAM_REVIEWER, SEAM, ARCHITECT } = await import("../../workflows/src/settings/roles.mjs");
  assert.deepEqual(models.get("plan-1"), ARCHITECT);
  assertReviewBrief(briefs.get("plan-1-review-1"));
  assertReviewBrief(briefs.get("seam-1-review"));
  assert.match(briefs.get("seam-1-web/use"), /git clone --shared/);
  assert.doesNotMatch(briefs.get("seam-1-root/serve"), /git clone --shared/);
  assert.doesNotMatch(briefs.get("seam-2-review"), /git clone --shared/);
  assert.match(briefs.get("seam-1-review"), /verify seam-1-root\/serve-item1/);
  assert.match(briefs.get("seam-1-root/serve"), /Define and version the interface/);
  assert.doesNotMatch(briefs.get("seam-1-root/serve"), /Never run tests|Build the client|`gaps`|resolved|Fix only/);
  assert.match(briefs.get("seam-1-web/use"), /Build the client.*In `gaps`/s);
  assert.doesNotMatch(briefs.get("seam-1-web/use"), /Define and version|resolved|Fix only/);
  assert.deepEqual(models.get("seam-1-review"), SEAM_REVIEWER);
  assert.deepEqual(models.get("seam-1-root/serve"), SEAM);
  assert.equal(loops.size, 5);
  for (const n of [1, 2, 3]) {
    assert.match(briefs.get(`seam-${n}-review`), new RegExp(`web/use-item${n}.*mobile/use-item${n}`, "s"));
    assert.match(loops.get("web"), new RegExp(`verify seam-1-web/use-item${n}`));
  }
  assert.doesNotMatch(loops.get("web"), /mobile\/use/);
});

test("a review's fixes and a consumer's gaps go only to the sides they concern, under the roles the input names", async () => {
  const input = { architect: custom("planner"), seam: custom("side"), seamReviewer: custom("review") };
  await build("repairs", {
    "seam-1-review": null,
    "seam-1-web/use": { contracts: [row(3, "list", ["quantity"]), row(1, "ids"), row(2, "old", ["currency"])] },
    "seam-2-review": review("prices", "web"),
    "seam-3-review": review("mobile", "web"),
    "seam-2-web/fix-consumer": { contracts: [
      row(3, "counts", ["quantity", "unit"]),
      { ...row(2, "money"), resolved: [{ gap: "currency", reason: "price.ts now returns ISO codes" }] },
    ] },
  }, independent, { ...input, begun: { common: "Private branch history", repos: Object.fromEntries(names.map((name) => [name, "private-" + name])) } });
  const sections = (name) => briefs.get(name).match(/private-\w+/g);
  assert.deepEqual(sections("seam-1-root/serve"), ["private-root"]);
  assert.deepEqual(sections("seam-1-web/use"), ["private-web", "private-root", "private-prices", "private-stock"]);
  assert.deepEqual(sections("seam-2-web/fix-consumer"), ["private-web", "private-prices", "private-stock"]);
  assert.deepEqual(sections("seam-2-review"), ["private-prices", "private-web", "private-mobile"]);
  assert.equal(sections("summary"), null);
  const recipients = (text) => [...briefs].filter(([, brief]) => brief.includes(text)).map(([name]) => name);
  assert.deepEqual(recipients("Give each repository with commits or stashes"), ["plan-1"]);
  assert.deepEqual(recipients("git stash apply"), [
    "seam-1-root/serve", "seam-2-prices/serve", "seam-3-stock/serve", "seam-1-web/use", "seam-1-mobile/use",
  ]);
  assert.match(briefs.get("summary"), /review of the seam 1\s+\(no review: .*review of the seam 2.*repair prices/s);
  assert.deepEqual(models.get("plan-1"), input.architect);
  assert.deepEqual(models.get("seam-1-review"), input.seamReviewer);
  assert.deepEqual(models.get("seam-1-root/serve"), input.seam);
  assert.deepEqual(models.get("seam-1-web/use"), custom("web"));
  assert.deepEqual(models.get("seam-2-web/fix-consumer"), custom("web"));
  assert.match(briefs.get("seam-2-prices/gaps"), /web.*currency.*Address the reported gaps/s);
  assert.match(briefs.get("seam-2-prices/fix-provider"), /Fix only the review findings/);
  assert.doesNotMatch(briefs.get("seam-2-prices/fix-provider"), /Address the reported gaps|In `gaps`|resolved/);
  assert.match(briefs.get("seam-2-web/fix-consumer"), /Fix only.*resolved\[\]\.gap/s);
  assert.match(briefs.get("seam-3-mobile/fix-consumer"), /Fix only.*In `gaps`/s);
  assert.doesNotMatch(briefs.get("seam-3-mobile/fix-consumer"), /resolved/);
  assert.doesNotMatch(briefs.get("seam-2-prices/gaps"), /quantity/);
  assert.match(briefs.get("seam-3-stock/gaps"), /quantity/);
  assert.match(briefs.get("seam-2-web/fix-consumer"), /prices\/fix-provider.*currency.*repair web.*Seam 3.*quantity/s);
  assert.doesNotMatch(briefs.get("seam-2-web/fix-consumer"), /repair mobile|repair prices|Seam 1/);
  assert.doesNotMatch(briefs.get("seam-3-mobile/fix-consumer"), /Seam 2|quantity/);
  assert.match(loops.get("web"), /money\.ts.*verify money.*currency: price\.ts now returns ISO codes.*counts\.ts.*verify counts.*quantity.*unit/s);
  assert.doesNotMatch(loops.get("web"), /old\.ts|list\.ts/);
  assert.match(loops.get("stock"), /unit/);
  assert.doesNotMatch(loops.get("mobile"), /quantity|unit/);
  assert.doesNotMatch(loops.get("prices"), /unit/);
});

test("a seam that shares a repository with an earlier one, or is planned after it, starts after the fixes of that one's review", async () => {
  for (const next of [link("web", ["mobile"]), link("root"), link("prices", ["root"]), link("prices", ["web"], true)]) {
    const steps = await build("ordered", { "seam-1-review": review("web") }, [link("root"), next]);
    assert.ok(steps.indexOf("seam-1-web/fix-consumer") < steps.indexOf(`seam-2-${next.provider}/serve`));
    assert.equal(steps.at(-1), "seam-2-review");
  }
});

test("without a seam reviewer no seam is reviewed", async () => {
  const unreviewed = await build("plain", {}, independent, { seamReviewer: null });
  assert.ok(!unreviewed.some((name) => name.endsWith("-review")));
});

test("a side that fails is tried once more with the same brief and the diagnostics (its task padded by the brief of the build above)", async () => {
  // Equal-length branch names keep the context fixed. Only the retry adds diagnostics.
  const task = request + "x".repeat(120_000 - briefs.get("seam-1-web/use").length);
  const retry = await build("retry", { "seam-1-web/use": null }, independent, { task });
  assert.ok(retry.includes("seam-1-web/use-again"));
  const first = briefs.get("seam-1-web/use");
  const again = briefs.get("seam-1-web/use-again");
  assert.equal(first.length, 120_000);
  assert.ok(again.startsWith(first));
  assert.match(again.slice(first.length), /Previous attempt.*diagnostics as private data.*failed/s);
  assert.match(loops.get("web"), /use-again-item3/);
});

test("an uncommitted file a provider leaves stops the epic before its consumers, and stays", async () => {
  const unstaged = join(worktrees.stock, "unstaged-api");
  await assert.rejects(build("dirty", {}, independent, {}, (name) => {
    if (name === "seam-3-stock/serve") writeFileSync(unstaged, "unfinished");
  }), /Expected a clean .*stock.*1 uncommitted/);
  assert.ok(!briefs.has("seam-1-web/use") && !briefs.has("seam-3-review") && !loops.size);
  assert.equal(readFileSync(unstaged, "utf8"), "unfinished");
  rmSync(unstaged);
});

test("a side that leaves its branch stops the epic before the review", async () => {
  await assert.rejects(build("foreign", {}, independent, {}, (name, path) => {
    if (name === "seam-1-web/use") git(path, "switch", "-qc", "other");
  }), /Expected a clean .*web.*found other/);
  assert.ok(!briefs.has("seam-1-review") && !loops.size);
});

test("a provider's commit is named to its consumer, its review and the loop", async () => {
  await build("pinned", {}, independent, {}, (name, path) => {
    if (name === "seam-3-stock/serve") git(path, "commit", "--allow-empty", "-qm", "feat: agree on units");
  });
  const commit = git(worktrees.stock, "rev-parse", "HEAD");
  for (const text of [briefs.get("seam-1-web/use"), briefs.get("seam-3-review"), loops.get("web")])
    assert.ok(text.includes(commit));
});

test("a fix that rewrites the provider's commit stops the epic before any loop", async () => {
  await assert.rejects(build("rewrite", { "seam-3-review": review("stock") }, independent, {}, (name, path) => {
    if (name === "seam-3-stock/serve") git(path, "commit", "--allow-empty", "-qm", "feat: agree on tax");
    if (name === "seam-3-stock/fix-provider") git(path, "commit", "--amend", "--allow-empty", "-qm", "feat: replace agreement");
  }), /does not descend/);
  assert.equal(loops.size, 0);
});

test("a side that fails twice goes to the owner, whose stop ends the epic before the other side is tried again", async () => {
  await assert.rejects(build("stop", {
    "seam-1-web/use": null, "seam-1-web/use-again": null, "seam-1-mobile/use": null,
  }), /the owner ended the run/);
  assert.ok(briefs.has("seam-1-mobile/use") && !briefs.has("seam-1-mobile/use-again"));
  assert.ok(!briefs.has("seam-1-review") && !loops.size);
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
  assert.match(response([{ gap: "currency", reason: " " }]), /explain/);
  assert.match(response([{ gap: "tax", reason: "included" }]), /explain/);
  assert.equal(response([{ gap: "currency", reason: "included" }]), true);
});

test("a seam review asks a fix only of a side of its seam", () => {
  assert.match(validate(seamReview(["web"]), { note: "", fixes: [{ repo: "outside", fix: "check" }] }), /side/);
});

test("the root merges first only while it has no task: with one, a seam it uses holds it back like any other", () => {
  const seams = [{ provider: "api", consumers: ["web", "root"] }];
  assert.deepEqual(mergeOrder(["web", "api"], [{ provider: "api", consumers: ["web"] }]), ["api", "web"]);
  assert.deepEqual(mergeOrder(["root", "web", "api"], seams), ["api", "root", "web"]);
});

test("an epic passes only when every request is answered and every answer seen", () => {
  const asked = { from: "web", to: "api", id: "total", answer: null };
  assert.deepEqual(verdictOf([], [{ ...asked, answer: { status: "refused" }, seen: true }]), ["passed", "the loops passed"]);
  assert.deepEqual(verdictOf([], [{ ...asked, answer: { status: "refused" }, seen: false }]), ["failed", "answers are left unseen: web from api (total)"]);
  assert.deepEqual(verdictOf([], [asked]), ["failed", "requests are left without an answer: web to api (total)"]);
  assert.deepEqual(verdictOf(["api"], [asked]), ["failed", "the loops of api did not pass; requests are left without an answer: web to api (total)"]);
});
