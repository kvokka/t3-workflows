// A milestone's stand is the system brought up from the program's worktrees, on the milestone's branch, by the
// project's `stack-up`. It comes up once the build passed and the architect asked for QA or an end-to-end run. Before
// that, its builds are asked for (`stack-build`) and a loop writes the end-to-end tests the plan names. On the stand
// those tests run (`stack-e2e`), and QA uses what the milestone built, the way a user does, and says whether it is what
// the task asks. A start of the stand that fails goes first to a loop that repairs its cause.
// Where the stand shows the task not done, the milestone is built again from where its build ended (`build`). Not so
// when an epic built only part of it (`rest`): then the milestone did not fit one epic. Nothing is built again where
// the stand could not be checked: the project has no script for it, a stack script lacked what no code gives, or QA
// could not look. What becomes of either is merge.mjs's.
import { tagOf } from "../engine/keys.mjs";
import { quoted } from "../engine/exec.mjs";
import { runLink } from "../engine/links.mjs";
import { discardCopy } from "../engine/scratch.mjs";
import { READ_RETRY, step, tryPromise, withAdvice } from "../engine/step.mjs";
import { bullets, fill } from "../engine/text.mjs";
import { keepPair } from "../evidence/comparison.mjs";
import { publish } from "../evidence/publish.mjs";
import { Tree } from "../git/tree.mjs";
import { comment } from "../github/comments.mjs";
import { marker } from "../github/gh.mjs";
import { abandon } from "../github/issues.mjs";
import { LoopResult } from "../loop/schemas.mjs";
import { lawsChanged, PLATFORM } from "../project/platform.mjs";
import { E2E_COMMAND } from "../project/scripts.mjs";
import { leftByChild, noted, stillAsLeft } from "../runs/checkouts.mjs";
import { childResult, loopLimits, loopPassed } from "../runs/results.mjs";
import { child, LOOP } from "../runs/runs.mjs";
import { begunFor } from "../sessions/brief.mjs";
import { testsToRun } from "./keys.mjs";
import { refsOf, startable } from "./places.mjs";
import { capture, checkLine } from "./qa.mjs";
import { bare, prepareStand, prerequisite, printed, runE2E, standDown, standHeads, standThere, upOf } from "./stack.mjs";

const { title } = T3;
const S = Schema;

const REWORKS = 2; // builds of a milestone again after its stand showed its task not done
// A script cut short, or one that lacked an access, a budget or a tool of the host, gave no verdict on the work.
const unchecked = (script, r) => r.timedOut || prerequisite(script, r);
// What QA's checks say of the milestone. A QA that made none looked at nothing: the stand was not checked.
export const verdictOf = (checks) =>
  checks.some((x) => x.state === "fail") ? "fail" : checks.length > 0 && checks.every((x) => x.state === "pass") ? "pass" : "blocked";

const notMerged = ({ n, milestone }, stored) => `Milestone ${n}, "${milestone.title}", is not merged. Its work is on ${stored.branch}.`;
const platformHead = (stored) => stored.repos.find((r) => r.repo === PLATFORM)?.head;

// A run of a loop of the platform, in its worktree on the milestone's branch, reviewed from where that branch stands.
// It is the loop that writes or repairs the milestone's end-to-end tests, or the one that repairs the start of its
// stand. `about` is for the title of the program's run.
// `{ runId, passed, said }`, and the build's result with the platform at the commit the loop left.
const loopOf = (c, stored, name, work, about) =>
  Effect.gen(function* () {
    const { input: { project, thread }, run, m, ticket, setup } = c;
    const worktree = setup.places[PLATFORM];
    const base = platformHead(stored);
    yield* c.endIfClosed(`open-${name}`, notMerged(c, stored));
    yield* title(`${m} · ${about} · ${c.milestone.title}`);
    const refs = setup.loop ? null : (yield* step(`${name}/refs`, { returns: S.Record(S.String, S.String) },
      refsOf(c, Object.fromEntries(stored.repos.map(({ repo }) => [repo, stored.branch])), Object.fromEntries(stored.repos.map(({ repo, head }) => [repo, head])))))[PLATFORM];
    const lent = { branch: stored.branch, head: base, dirty: 0 };
    yield* step(`${name}/lent`, { returns: S.Void }, noted(run.id, { project, worktree, branch: stored.branch }, lent));
    const loop = yield* child(
      { run: run.id, tag: m, parentTag: tagOf(c.id) },
      name,
      LOOP,
      `${run.id}/${name}`,
      {
        project, worktree, base, ...loopLimits(c.input), ...work, issue: ticket, ...(thread && { thread }),
        parent: { branch: stored.branch, head: base, lender: c.branch, ...(refs && { refs }), ...(!c.milestone.fresh && setup.left && { begun: begunFor(setup.left, [PLATFORM]) }) },
      },
    );
    const result = yield* step(
      `${name}/result`,
      { returns: S.NullOr(LoopResult), retry: READ_RETRY },
      childResult(loop, run.id, LoopResult, stored.branch, worktree),
    );
    // A loop that didn't pass can have written its commits anew. Nothing of them is accepted, and the owner decides about the milestone.
    const place = { project, worktree, branch: stored.branch, creator: c.branch, base: loopPassed(result) ? base : `refs/heads/${c.branch}` };
    // Whatever somebody did there since the loop waits for them, also after a cancelled one.
    const { head, dirty } = yield* step(`${name}/head`, { returns: Tree }, result?.left
      ? stillAsLeft(run.id, place, result.left) : leftByChild(run.id, loop.runId, place, lent));
    // The members were built under the laws of their plan.
    const laws = !setup.loop && (yield* step(`${name}/laws`, { returns: S.Boolean, retry: READ_RETRY }, tryPromise(() => lawsChanged(worktree, base, head))));
    const passed = loopPassed(result) && result.head === head && dirty === 0 && !laws;
    const said = [
      result ? result.outcome : `its run ${loop.runId} ${loop.outcome} without an accepted result`,
      result?.summary,
      loopPassed(result) && result.head !== head && `The reviewed head ${result.head} differs from the worktree HEAD ${head}.`,
      dirty && `The worktree has ${dirty} uncommitted paths.`,
      laws && "It changed the shared laws, which only the plan of a milestone may change.",
    ].filter(Boolean).join("\n\n");
    return {
      runId: loop.runId, passed, said,
      stored: {
        ...stored,
        ...(!passed && { disposition: "stopped", outcome: `${name} did not pass. ${said}` }),
        repos: stored.repos.map((r) => (r.repo === PLATFORM
          ? { ...r, head, ...(passed && result.comparison && { comparison: result.comparison }) } : r)),
      },
    };
  });

// No stand, and none for the owner's preview to bring up: the project has no `stack-up`, or a loop or QA stopped work
// that no review let onto a stand. Where a check leaves `shown` null instead, `settle` of merge.mjs brings
// one up for the owner, and gets this same shape from a project without a stand.
const NONE = { stand: null, up: null };
// A stand of a milestone, as each phase of its check hands it to the next. It holds the build's result as the loops
// left it (`stored`) and the loop that wrote the tests (`writer`). It holds the stand (`stand`: null when the project
// has none) and what of it the owner gets (`shown`). It also holds whether it showed the task not done (`failed`), and
// the checks it still owes (`pendingWrite`, `pendingRun`, `qa`). A phase that ends the check sets `over`, and `blocked`
// when what stood in the way was no fault of the work.
const over = (r, shown, blocked = null) => ({ ...r, shown, blocked, over: true });
// Only a product repair admits new commits. A replay still checks inside each script step.
const verify = (c, r) => standThere(c, r.stored);
// On the milestone's issue and in what the owner and the next architect read.
const told = (c, { k, tag, found }, what, verdict, text, { suffix = "", post = step.try } = {}) =>
  Effect.gen(function* () {
    found.push(`### ${what} ${k + 1}: ${verdict}\n\n${text}`);
    c.shows.push(found.at(-1));
    c.heads.push(`${what} ${k + 1}: ${verdict}`);
    yield* post(
      `gh-${what.toLowerCase()}-${tag}${suffix}`,
      { returns: S.String },
      comment(c.run.id, c.input.project, c.ticket, marker("program", c.id, c.m, `${what.toLowerCase()}-${k + 1}${suffix}`), `## ${what} ${k + 1} of milestone ${c.n}: ${verdict}\n\n${what === "QA" ? text : runLink(c.run.id, "Stand details in T3")}`),
    );
  });

// A check the owner asked for again takes the commits made on the milestone's branch since its build.
const accepted = (c, r) =>
  Effect.gen(function* () {
    const { stored } = r;
    const now = yield* step(`heads-${r.tag}`, { returns: S.Record(S.String, S.String), retry: READ_RETRY },
      Effect.gen(function* () {
        const heads = yield* standHeads(c.setup.places, stored, c.branch, `refs/heads/${c.branch}`);
        // Nothing holds the run to a repair that lacks something. The person can add that and go on.
        return yield* Effect.as(Effect.mapError(startable(c, stored.repos.map((x) => ({ ...x, head: heads[x.repo] }))),
          (cause) => cause.advice || cause.forPerson ? cause : withAdvice(`The program can't take ${stored.branch}: ${cause.message}`, "Commit there what it lacks")), heads);
      }));
    const moved = stored.repos.filter((x) => x.head !== now[x.repo]);
    return {
      ...r,
      changes: [...r.changes, ...moved.map((x) => `${x.repo}: ${x.head} → ${now[x.repo]}`)],
      stored: { ...stored, repos: stored.repos.map((x) => {
        if (x.head === now[x.repo]) return x;
        const { comparison: _, ...changed } = x;
        return { ...changed, head: now[x.repo] };
      }) },
    };
  });

// The stand of the platform's commit, its builds asked for: ahead while tests are written, then again (`suffix`) at each
// commit a loop left, for any image still missing.
const ordered = (c, r, suffix = "") =>
  Effect.gen(function* () {
    const { stand, build, blocker } = yield* prepareStand(c, r.stored, r.tag + suffix, r.looked);
    r = { ...r, stand };
    if (!build?.code) return r;
    yield* told(c, r, "Builds", blocker ? "⛔ builds blocked" : "⚠️ build request failed",
      `\`stack-build\` exited ${build.code}:\n\n${build.tail}\n\n${printed(stand, "stack-build")}`, { suffix });
    return blocker ? over(r, { stand, up: null, blocker }, "the stand's builds are blocked") : r;
  });

// The end-to-end tests the plan names, written by a loop of the platform. Tests a writer passed are kept across stands.
const written = (c, r) =>
  Effect.gen(function* () {
    const { n, milestone, prompts } = c;
    if (!r.write || r.writer) return r;
    const writer = yield* loopOf(c, r.stored, `e2e-write-${n}`, {
      task: fill(prompts.e2e, {
        write: r.write,
        run: testsToRun(r.run),
        repos: bullets(Object.keys(c.setup.repos).map((name) => `\`${name}\`: \`${c.setup.places[name]}\``)) || "(none: this is the only repository)",
        task: milestone.task,
        summary: r.stored.summary ?? "(none)",
      }),
    }, "the end-to-end tests are written");
    r = { ...r, writer, stored: writer.stored };
    if (!writer.passed) {
      yield* told(c, r, "E2E", "❌ the tests were not written", `The loop that writes them did not pass: ${writer.said}`);
      return over(r, NONE);
    }
    r = { ...r, pendingWrite: "" };
    return r.stand?.head !== platformHead(r.stored) ? yield* ordered(c, r, "-written") : r;
  });

// The stand brought up. A start that failed is a defect of the project's code: a new loop repairs its cause, and the
// stand starts again from its commit.
const started = (c, r) =>
  Effect.gen(function* () {
    const { m, milestone, prompts } = c;
    const { tag } = r;
    // Writing tests alone needs no stand.
    if (!r.looked) return over(r, null);
    if (r.stand === null) {
      yield* told(c, r, "Stand", "⛔ there is none", "The project has no stand:up task. The requested stand checks could not run.");
      return over(r, NONE, "the project has no task `stand:up` to bring its stand up");
    }
    let { stand } = r;
    const start = (up) => `\`${stand.up}\` exited ${up.code}` + (up.code === 0 ? "." : `:\n\n${up.tail}`);
    yield* title(`${m} · its stand starts · ${milestone.title}`);
    let up = yield* upOf(c, stand, tag, verify(c, r));
    let text = start(up);
    if (up.code !== 0 && !unchecked("stack-up", up)) {
      yield* standDown(c, `${tag}-red`);
      const head = platformHead(r.stored);
      const fixed = yield* loopOf(
        c,
        r.stored,
        `stand-fix-${tag}`,
        {
          task: fill(prompts["stand-red"], {
            up: stand.up,
            code: up.code,
            start: `${bare(stand)} ${quoted(stand.up)}`,
            stop: `${bare(stand)} ${quoted(stand.down)}`,
            files: printed(stand, "stack-up"),
            out: up.tail,
          }),
        },
        "the start of its stand is repaired",
      );
      r = { ...r, stored: fixed.stored };
      text += `\n\nThe loop that repairs the start, given that failure: ${fixed.said}`;
      if (!fixed.passed) {
        yield* told(c, r, "Stand", "❌ its repair did not pass", text);
        return over(r, { stand, up });
      }
      if (platformHead(r.stored) === head) {
        // A loop that passed changing nothing found no cause in the code: no build repairs what is not there.
        yield* told(c, r, "Stand", "⛔ it could not start", `${text}\n\n${printed(stand, "stack-up")}`);
        return over(r, { stand, up }, "its stand did not start, and the loop that repairs it found no cause in the code");
      }
      r = yield* ordered(c, r, "-fixed");
      if (r.over) return r;
      if (r.stand === null) return over(r, NONE, "the project has no task `stand:up` to bring its stand up");
      ({ stand } = r);
      up = yield* upOf(c, stand, `${tag}-again`, verify(c, r));
      text += `\n\nStarted again from its commit: ${start(up)}`;
    }
    if (up.addresses) stand = { ...stand, addresses: up.addresses };
    r = { ...r, stand, shown: { stand, up } };
    if (unchecked("stack-up", up)) {
      yield* told(c, r, "Stand", "⛔ it could not start", `${text}\n\n${printed(stand, "stack-up")}`);
      return over(r, { ...r.shown, blocker: prerequisite("stack-up", up) }, "its stand could not start");
    }
    const failed = up.code !== 0;
    yield* told(c, r, "Stand", failed ? "❌ it did not start" : "✅ it is up", `${text}\n\n${printed(stand, "stack-up")}`);
    return { ...r, failed };
  });

// The requested end-to-end tests run on the stand. A test that fails goes to a loop on the current branch, with the
// stand up: only a test that changed runs again, its change reviewed.
const tested = (c, r) =>
  Effect.gen(function* () {
    const { m, milestone, prompts } = c;
    const { tag, run, write, stand, shown } = r;
    if (r.failed || run.mode === "none") return r;
    const names = run.mode === "named" ? run.names : [];
    yield* title(`${m} · the end-to-end tests run · ${milestone.title}`);
    let output = "stack-e2e";
    let tests = yield* runE2E(c.run.id, stand, `e2e-${tag}`, names, output, verify(c, r));
    if (tests === null) {
      yield* told(c, r, "E2E", "⛔ nothing runs them", "The project has no stand:e2e task: the end-to-end tests the owner asked for did not run.");
      return over(r, shown, "the project has no task `stand:e2e` to run its end-to-end tests");
    }
    let fix = "";
    if (tests.code !== 0 && !unchecked("stack-e2e", tests)) {
      const { writer, stored } = r;
      // Existing tests and a rebuilt epic on a new branch need a fresh diagnosis.
      const same = writer?.stored.branch === stored.branch;
      const task = fill(prompts["e2e-red"], {
        run: names.map(quoted).join(" "),
        bare: bare(stand),
        command: quoted(E2E_COMMAND + ' "$@"'),
        out: `stack-e2e exited ${tests.code}.\n\n${tests.tail}\n\n${printed(stand, output)}`,
      });
      const fixed = yield* loopOf(c, stored, `e2e-fix-${tag}`, same ? { continue: writer.runId, task } : {
        task: [
          task,
          `## Milestone task\n\n${milestone.task}\n\n## Requested scenarios\n\n${write || testsToRun(run)}`,
          writer && `## Test work on ${writer.stored.branch}\n\n${writer.said}`,
          `## Build on ${stored.branch}\n\n${stored.summary ?? "(none)"}`,
        ].filter(Boolean).join("\n\n"),
      }, "the end-to-end tests are repaired");
      r = { ...r, stored: fixed.stored, writer: fixed };
      fix = `\n\n${same ? "The loop that wrote the tests" : `The repair loop on ${fixed.stored.branch}`}, given the failure: ${fixed.said}`;
      const moved = platformHead(fixed.stored) !== platformHead(stored);
      if (!fixed.passed || moved) fix += `\n\nFirst run (exit ${tests.code}). ${printed(stand, output)}`;
      if (!fixed.passed) {
        yield* told(c, r, "E2E", "❌ its repair did not pass", `${tests.tail}${fix}`);
        return over(r, shown);
      }
      // Only a test that changed runs again, its change reviewed: the system on the stand is the one that failed it.
      if (moved) {
        const retry = `e2e-${tag}-again`;
        output = `stack-${retry}`;
        tests = yield* runE2E(c.run.id, stand, retry, names, output, verify(c, r));
        if (!tests) {
          yield* told(c, r, "E2E", "⛔ nothing runs them", `The repair left no stand:e2e task.${fix}`);
          return over(r, shown, "the repair left no stand:e2e task");
        }
      }
    }
    if (unchecked("stack-e2e", tests)) {
      yield* told(c, r, "E2E", "⛔ the end-to-end tests could not run", `\`stack-e2e\` exited ${tests.code}:\n\n${tests.tail}\n\n${printed(stand, output)}${fix}`);
      return over(r, { ...shown, blocker: prerequisite("stack-e2e", tests, output) }, "its end-to-end tests could not run");
    }
    const failed = tests.code !== 0;
    yield* told(
      c, r,
      "E2E",
      failed ? "❌ the end-to-end tests fail" : "✅ the end-to-end tests pass",
      `\`stack-e2e\` ran ${testsToRun(run)} and exited ${tests.code}.\n\n${tests.tail}\n\n${printed(stand, output)}${fix}`,
    );
    return { ...r, failed, pendingRun: failed };
  });

// QA uses what the milestone built on the stand, and its evidence goes to GitHub.
const seen = (c, r) =>
  Effect.gen(function* () {
    const { input, id, m, milestone } = c;
    const { k, tag, stand } = r;
    if (r.failed || !milestone.qa) return r;
    yield* title(`${m} · QA looks at it · ${milestone.title}`);
    const branch = `qa/${id}/${m}-${k + 1}`;
    const { checks, report, folder, copy, notice, stopped } = yield* capture(c, r.stored, stand, tag, branch, () => verify(c, r));
    if (stopped) {
      yield* standDown(c, `${tag}-shots`);
      yield* told(c, r, "QA", "⛔ evidence unavailable", notice);
      return over({ ...r, stored: { ...r.stored, disposition: "stopped", outcome: notice } }, NONE);
    }
    let { shown } = r;
    // Both the push and the links must arrive. Stop the stand before a retry can pause.
    const deliver = (name, options, send) => Effect.gen(function* () {
      const sent = yield* step.try(name, options, send);
      if (sent.outcome === "done") return;
      if (shown) {
        yield* standDown(c, name);
        shown = null;
      }
      yield* step(`${name}-retry`, options, send);
    });
    let at = null;
    let link = "";
    if (copy) {
      yield* deliver(`gh-shots-${tag}`, { returns: S.Void }, publish(c.run.id, input.project, copy, branch));
      yield* step(`discard-shots-${tag}`, { returns: S.Void }, discardCopy(c.run.id, copy.path));
      const repo = c.issue.split("/issues/")[0];
      at = `${repo}/blob/${copy.head}/`;
      // Keep a link to every file even if GitHub's comment limit cuts the report short.
      link = `[QA evidence](${repo}/tree/${copy.head})\n\n`;
    }
    const verdict = verdictOf(checks ?? []);
    const qa = milestone.qa.filter(({ id }) => !checks?.some((check) => check.id === id && check.state === "pass"));
    const failed = verdict === "fail";
    const text = checks ? `${report}\n\n${checks.map((x) => checkLine(x, at, folder)).join("\n")}` : `QA gave no result: ${notice}`;
    yield* told(c, r, "QA", failed ? "❌ what a user gets falls short of the task" : verdict === "blocked" ? "⛔ required checks incomplete" : "✅ all planned checks passed",
      link + text, { post: copy ? deliver : step.try });
    r = { ...r, shown, qa, failed };
    return verdict !== "blocked" ? r
      : over(r, shown, !checks ? "QA gave no result" : checks.length > 0 ? "QA could not complete all planned checks" : "QA made no check of its stand");
  });

// Built again: the stand goes, and so do the issues an epic made, whose work the next build carries on.
// `{ built, stored }` of the new build, each repository it left alone keeping its checked comparison.
const rebuilt = (c, r, built, build) =>
  Effect.gen(function* () {
    const { input, id, n, m, ticket } = c;
    const { k, tag, stored } = r;
    // A delivery that failed stopped the stand already.
    if (r.shown) yield* standDown(c, tag);
    yield* step.try(
      `gh-rework-${tag}`,
      { returns: S.Array(S.String) },
      abandon(
        c.run.id,
        input.project,
        ticket,
        marker("program", id, m, `rework-${k + 1}`),
        built.runId,
        `## Milestone ${n} is built again\n\nIts stand showed the task not done. The work of ` +
          `\`${stored.branch}\` is carried on, on this issue; the issues an epic made for it are closed.`,
      ),
    );
    const again =
      `## Built again\n\nThis milestone was built on \`${stored.branch}\`, and its review passed, but the running ` +
      `system on its stand showed gaps. The repair covers those gaps and preserves working behaviour.\n\n` +
      `### What was built\n\n${stored.summary ?? "(no summary)"}` +
      `\n\n### What the stand showed\n\n${r.found.join("\n\n")}`;
    const previous = new Map(stored.repos.map((x) => [x.repo, x]));
    const next = yield* build(`/qa${k + 1}`, again, { built, stored });
    return next.stored ? { ...next, stored: { ...next.stored, repos: next.stored.repos.map((x) => keepPair(previous.get(x.repo), x)) } } : next;
  });

// What becomes of a milestone whose build passed and whose plan has `qa` or `e2e`, from the run's context `c`. The
// builds of its stand are asked for (`ordered`), and a loop writes the end-to-end tests the plan names (`written`).
// Then the stand comes up (`started`), the requested tests run on it (`tested`) and QA looks at it (`seen`).
// A start that fails goes to a new loop, which repairs its cause with a test that fails first. When that loop passed
// and moved the platform, the stand comes up once more from its commit. A test that fails goes to a loop on the current
// branch, with the stand up: a fault of the test is repaired there and the tests run again. A run of that loop that did
// not pass left tests no review let through: they are not run before another one, reviewed from where it began, has
// passed. While the stand shows the task not done, the milestone is built again from the branch its build ended on
// (`build`), REWORKS times at most. It is not built again when an epic left a `rest`: the milestone did not fit one
// epic. A stand that could not be checked builds nothing again: `blocked` says what stood in the way. `next` is where a
// check of the work goes on (`from`) once the owner repaired the cause. Retrying after exit 75 pins the commits.
// The count of builds again is kept across retries.
// `{ built, stored, shown, failed, blocked, next }`: the last build and its result, its stand as it was left, and
// whether the last one showed the task not done. The stand is left up for the owner; it is null when none came up and
// the owner's preview may bring one, NONE when there is none to bring. What every stand showed, and each of its results
// in a line, joins `shows` and `heads` of `c`.
export const checkOf = (c, built, stored, build, from = { k: 0, writer: null, reworks: 0 }) =>
  Effect.gen(function* () {
    const { n, milestone } = c;
    const write = milestone.e2e?.write.trim() ?? ""; // the end-to-end tests to write
    const run = milestone.e2e?.run ?? { mode: "none" };
    const looked = !!milestone.qa || run.mode !== "none";
    const endIfClosed = ({ tag, stored }, part) => c.endIfClosed(`open-stand-${tag}-${part}`, notMerged(c, stored));
    let writer = from.writer; // the last run of the loop that writes the end-to-end tests (`loopOf`)
    let reworks = from.reworks; // the times the milestone was built again
    let changes = from.changes ?? [];
    for (let k = from.k; ; k++) {
      // Each new stand starts with all checks pending. Keep tests that already passed writing review.
      let r = {
        k, tag: `${n}-${k + 1}`, write, run, looked, stored, writer, changes, found: [], // `found`: what this stand showed
        stand: undefined, shown: null, failed: false, blocked: null, over: false,
        pendingWrite: !writer && write ? milestone.e2e.write : "", pendingRun: run.mode !== "none", qa: milestone.qa,
      };
      const done = () => {
        const deferred = {
          ...(r.qa?.length && { qa: r.qa }),
          ...((r.pendingWrite || r.pendingRun) && { e2e: { write: r.pendingWrite, run } }),
        };
        return {
          built, stored: r.stored, shown: r.shown, failed: r.failed, blocked: r.blocked,
          deferred: Object.keys(deferred).length ? deferred : null,
          next: { k: k + 1, writer: r.writer, reworks, changes: r.changes },
        };
      };
      // The owner can have mended the commits of a build that did not pass, too. They still decide on it.
      if (stored?.repos.length && !from.pinned && k === from.k && k > 0) r = yield* accepted(c, r);
      if (stored?.disposition !== "passed") return done();
      if (!looked && (!write || writer)) return done();
      const fit = yield* step.try(`fit-${r.tag}`, { returns: S.Void, retry: READ_RETRY, asks: true }, startable(c, r.stored.repos));
      if (fit.outcome === "failed") {
        yield* told(c, r, "Stand", "⛔ it could not start", `The program can't take these commits.\n\n${fit.reason}`);
        r = over(r, NONE, "its commits can't go into the program");
        return done();
      }
      for (const [i, phase] of [ordered, written, started, tested, seen].entries()) {
        yield* endIfClosed(r, `${i + 1}`);
        r = yield* phase(c, r);
        if (r.over) return done();
      }
      // An epic that built only part of the milestone is not built again: its stand judged the whole task.
      if (!r.failed || reworks === REWORKS || r.stored.rest) return done();
      reworks++;
      ({ writer, changes } = r);
      yield* endIfClosed(r, "rework");
      ({ built, stored } = yield* rebuilt(c, r, built, build));
    }
  });
