// The interfaces between the repositories of an epic, built and reviewed before its loops. The tests cover the sessions
// of each side, what each is told, and what the loops take over from them, over real checkouts and a fake T3.
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { assertReviewBrief, beforeStep, commands, git, records, refused, validate } from "../support/runtime.mjs";
import { keepSettings } from "../support/records.mjs";
import { provenTo } from "../support/repos.mjs";
import { build, closed, connect, head, link, names, review, row, single, stage, twin } from "../support/seams.mjs";

const { begunBy } = await import("../../workflows/src/commands/resume.mjs");
const { sideResult, seamReview } = await import("../../workflows/src/epic/schema.mjs");
const { verdictOf } = await import("../../workflows/src/epic/loops.mjs");
const { mergeOrder } = await import("../../workflows/src/github/pulls.mjs");

// The epic `id` of a program whose issue is as `state()` says.
const whole = (t, id, state, options) => {
  const issue = "https://github.com/o/shop/issues/1", heads = {};
  const s = stage(t, id, { ...options, input: { parent: { run: "whole", key: id, tag: "m1", issue, lender: "program/p", plan: "", heads } } });
  Object.assign(heads, s.bases);
  keepSettings("whole");
  records.set(`children/epic/${id}`, { parent: "whole", id, workflow: "epic", key: id });
  commands.runs.whole = { run: { endedAt: null, status: "waiting" }, steps: [] };
  for (const path of Object.values(s.paths)) {
    provenTo(path, "program/p");
    records.set(`worktrees${path}`, ["whole"]);
  }
  commands.gh = (args) => args.join(" ").includes("{ url state }") ? { data: { resource: { url: issue, state: state() } } } : refused("offline");
  return s;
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

test("no session mends its page once somebody has closed the issue of the program that waits for the epic", async (t) => {
  const page = (path) => join(path, "guide.md");
  const writers = [];
  let state = "OPEN";
  const s = whole(t, "mending", () => state, { seams: single, edit: (name, path) => {
    if (writers.push(name) > 1) return;
    writeFileSync(page(path), "# Guide\n");
    git(path, "add", "guide.md");
    git(path, "commit", "-qm", "docs: add a guide");
    state = "CLOSED";
  } });
  commands.on = (file, args) => {
    if (file === "claude") return [{ id: "engineering-principles@o", enabled: true, installPath: "/plugin" }];
    if (file === "python3") return existsSync(page(args[args.indexOf("--project") + 1])) ? refused("Expected a nonempty list of tags") : { interfaceVersion: 1, split: [] };
  };
  t.after(() => { commands.on = null; });
  await assert.rejects(s.run(), /^Error: Somebody closed \S+issues\/1, which ends the work on it\. Open it again, then run t3 workflow resume mending/);
  assert.equal(git(s.paths.platform, "log", "-1", "--format=%s"), "docs: add a guide");
  assert.deepEqual(writers, ["plan-1"]);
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
  assert.deepEqual(recipients("stash apply --index").sort(), [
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

test("what the owner says to go on after a failed session of a seam reaches the epic that plans the work again", async (t) => {
  const { run, sessions, paths } = stage(t, "words", { seams: single, answers: Object.fromEntries(["", "-again", "-again-2"].map((n) => [`seam-1-web/use${n}`, null])) });
  let asked = 0;
  T3.ask = () => Effect.sync(() => ({ value: asked++ ? { choice: "stop" } : { choice: "again", reason: "Count in boxes." } }));
  await assert.rejects(run(), /the owner ended the run/);
  assert.ok(sessions.has("seam-1-web/use-again"));
  for (const path of Object.values(paths)) git(path, "clone", "-q", "--bare", ".", `${path}.git`); // the resume reads origin
  assert.match((await begunBy(paths.platform, ["words"], "resume").run()).planAnswers, /after a session of `web` on seam 1 gave no result: Count in boxes\./);
});

test("no other phase of a seam begins once somebody has closed the issue of the program that waits for the epic", async (t) => {
  for (const [when, seen] of [["seam-1-stock/serve", 1], ["seam-1-web/use", 2]]) {
    let state = "OPEN";
    const s = whole(t, "closing", () => state, { seams: single, during: (name) => { if (name === when) state = "CLOSED"; } });
    await assert.rejects(s.run(), /somebody closed \S+issues\/1, which ends the epic/);
    assert.equal(s.seams().length, seen, when);
  }
});

test("an epic that stops after one side failed keeps what the other sides did, and pushes no commit of the failed one", async (t) => {
  const { run, paths, bases } = stage(t, "halves", {
    seams: twin, answers: { "seam-1-prices/serve": null, "seam-1-prices/serve-again": null },
    edit: (name, path) => { if (name === "seam-2-stock/serve") git(path, "commit", "--allow-empty", "-qm", "feat: agree on units"); },
  });
  await assert.rejects(run(), /the owner ended the run/);
  const { disposition, repos } = records.get("run-results/halves");
  const heads = Object.fromEntries(repos.map(({ repo, head }) => [repo, head]));
  assert.deepEqual([disposition, heads.stock, heads.prices], ["stopped", head(paths.stock), bases.prices]);
  assert.notEqual(heads.stock, bases.stock);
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

for (const [read, repo] of [["laws", "platform"], ["laws/web", "web"]]) test(`a change that spoils the laws of ${repo} right before an epic reads them pauses it`, async (t) => {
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
