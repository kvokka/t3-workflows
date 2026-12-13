// A milestone's stand (program.mjs): the system brought up from the program's worktrees, on the milestone's branch, by
// the root's `stack-up`, once its build passed and the architect asked for QA or an end-to-end run. Before
// it comes up, its builds are asked for (`stack-build`) and a loop of the root writes the end-to-end tests it names;
// on it those tests run (`stack-e2e`) and QA uses what the milestone built, the way a user does, and says whether
// it is what the task asks. A start of the stand that fails goes first to a loop of the root that repairs its cause.
// Where the stand shows the task not done, the milestone is built again from where its build
// ended (`build` of lib/program-build.mjs), unless an epic built only part of it (`rest`): then the milestone did not
// fit one epic. Where the stand could not be checked (the root has no script for it, a stack script lacked what no code
// gives, QA could not look), nothing is built again. What becomes of either is lib/program-merge.mjs's.
import { capture, checkLine, discard, publish } from "./program-evidence.mjs";
import { begunFor } from "./brief.mjs";
import { keepPair } from "./comparison.mjs";
import { abandon, comment, marker } from "./github.mjs";
import { consumers, recheck } from "./final-ci.mjs";
import { onBranch } from "./ownership.mjs";
import { tagOf, testsToRun } from "./program-keys.mjs";
import { bare, prepareStand, prerequisite, printed, quoted, runE2E, standDown, standHeads, upOf } from "./program-stack.mjs";
import { LOOP, LoopResult, Tree, bullets, child, fill, loopLimits, loopPassed, childResult, runLink } from "./shell.mjs";
import { READ_RETRY, step } from "./step.mjs";

const { title } = T3;
const S = Schema;

const REWORKS = 2; // builds of a milestone again after its stand showed its task not done
// A script cut short, or one that lacked an access, a budget or a tool of the host, gave no verdict on the work.
const unchecked = (script, r) => r.timedOut || prerequisite(script, r);
// What QA's checks say of the milestone. A QA that made none looked at nothing: the stand was not checked.
export const verdictOf = (checks) =>
  checks.some((x) => x.state === "fail") ? "fail" : checks.length > 0 && checks.every((x) => x.state === "pass") ? "pass" : "blocked";

const rootHead = (stored) => stored.repos.find((r) => r.repo === "root")?.head;

// A run of a loop of the root, in its worktree on the milestone's branch, reviewed from where that branch stands: the
// loop that writes or repairs the milestone's end-to-end tests, or the one that repairs the start of its stand: `about`,
// for the title of the program's run.
// `{ runId, passed, said }`, and the build's result with the root at the commit the loop left.
const loopOf = (c, stored, name, input, about) =>
  Effect.gen(function* () {
    const { run, m, ticket, setup } = c;
    const root = setup.places.root;
    const base = rootHead(stored);
    yield* title(`${m} · ${about} · ${c.milestone.title}`);
    const loop = yield* child(
      { run: run.id, tag: m, parentTag: tagOf(c.id) },
      name,
      LOOP,
      `${run.id}/${name}`,
      {
        project: c.input.root, worktree: root, branch: stored.branch, base, ...loopLimits(c.input.epic), ...input,
        ...(!c.milestone.fresh && setup.left && { begun: begunFor(setup.left, ["root"]) }),
        ...(ticket ? { issue: ticket } : {}), ...(c.input.thread ? { watcher: c.input.thread } : {}),
      },
    );
    const result = yield* step(
      `${name}/result`,
      { returns: S.NullOr(LoopResult), retry: READ_RETRY },
      childResult(loop, LoopResult, stored.branch, root),
    );
    const { head, dirty } = yield* step(`${name}/head`, { returns: Tree },
      onBranch({ project: c.input.root, worktree: root, branch: stored.branch, base }));
    const passed = loopPassed(result) && result.head === head && dirty === 0;
    const said = [
      result ? result.outcome : `its run ${loop.runId} ${loop.outcome} without an accepted result`,
      result?.summary,
      loopPassed(result) && result.head !== head && `The reviewed head ${result.head} differs from the worktree HEAD ${head}.`,
      dirty && `The worktree has ${dirty} uncommitted paths.`,
    ].filter(Boolean).join("\n\n");
    return {
      runId: loop.runId, passed, said,
      stored: {
        ...stored,
        ...(!passed && { disposition: "stopped", outcome: `${name} did not pass. ${said}` }),
        repos: stored.repos.map((r) => (r.repo === "root"
          ? { ...r, head, ...(passed && result.comparison && { comparison: result.comparison }) } : r)),
      },
    };
  });

// What becomes of a milestone whose build passed and whose plan has `qa` or `e2e`, from the run's context `c`. The
// builds of its stand are asked for, the root's loop writes the end-to-end tests the plan names, the stand comes up,
// the requested tests run on it and QA looks at it. A start that fails goes to a new loop of the root, which repairs its
// cause with a test that fails first; when it passed and moved the root, the stand comes up once more from its
// commit. A test that fails goes to a loop on the current branch, with the stand up: a fault of the test is repaired
// there and the tests run again. A run of that loop that did not pass left tests no review let through: they are not
// run before another one, reviewed from where it began, has passed. While the stand shows the task not done, the
// milestone is built again from the branch its build ended on (`build`), REWORKS times at most; not when an epic left a
// `rest`: the milestone did not fit one epic. A stand
// that could not be checked builds nothing again: `blocked` says what stood in the way. `next` is where a check of the
// work goes on (`from`) once the owner repaired the cause. Retrying after exit 75 pins the commits.
// The count of builds again is kept across retries.
// `{ built, stored, shown, failed, blocked, next }`: the last build and its result, its stand as it was left (up for
// the owner; null when none came up), and whether the last one showed the task not done. What every stand showed, and
// each of its results in a line, joins `shows` and `heads` of `c`.
const inspect = (c, built, stored, build, from = { k: 0, writer: null, reworks: 0 }) =>
  Effect.gen(function* () {
    const { input, id, n, m, milestone, ticket, prompts } = c;
    const write = milestone.e2e?.write.trim() ?? ""; // the end-to-end tests to write
    const run = milestone.e2e?.run ?? { mode: "none" };
    const names = run.mode === "named" ? run.names : [];
    const looked = !!milestone.qa || run.mode !== "none";
    let writer = from.writer; // the last run of the loop that writes the end-to-end tests (`loopOf`)
    let reworks = from.reworks; // the times the milestone was built again
    let changes = from.changes ?? [];
    // An epic rebuilding the milestone can omit an earlier task. That member still needs a checked pair.
    const members = new Map(from.members);
    for (let k = from.k; ; k++) {
      // A rebuild has its own plan. Retries of its stand still use that plan's root.
      const approved = k === from.k && from.approved ? from.approved : stored && rootHead(stored);
      for (const r of stored?.repos ?? []) if (r.rootHead && r.repo !== "root") members.set(r.repo, r.rootHead);
      // Each new stand starts with all checks pending. Keep tests that already passed writing review.
      let pendingWrite = !writer && write ? milestone.e2e.write : "";
      let pendingRun = run.mode !== "none";
      let qa = milestone.qa;
      const done = (shown, failed, blocked = null) => {
        const deferred = {
          ...(qa?.length && { qa }),
          ...((pendingWrite || pendingRun) && { e2e: { write: pendingWrite, run } }),
        };
        return {
          built, stored, shown, failed, blocked, deferred: Object.keys(deferred).length ? deferred : null,
          next: { k: k + 1, writer, reworks, changes, approved, members: [...members] },
        };
      };
      if ((!looked && (!write || writer)) || stored?.disposition !== "passed") return done(null, false);
      const tag = `${n}-${k + 1}`;
      // Only a product repair admits new commits. A replay still checks inside each script step.
      const verify = () => standHeads(c.setup.places, stored);
      if (!from.pinned && k === from.k && k > 0) {
        const now = yield* step(`heads-${tag}`, { returns: S.Record(S.String, S.String), retry: READ_RETRY },
          standHeads(c.setup.places, stored, `refs/heads/${c.branch}`));
        const moved = stored.repos.filter((r) => r.head !== now[r.repo]);
        changes = [...changes, ...moved.map((r) => `${r.repo}: ${r.head} → ${now[r.repo]}`)];
        stored = { ...stored, repos: stored.repos.map((r) => {
          if (r.head === now[r.repo]) return r;
          const { rootHead, comparison, ...changed } = r;
          return { ...changed, head: now[r.repo] };
        }) };
      }
      const found = []; // what this stand showed, for the run that builds the milestone again
      // On the milestone's issue and in what the owner and the next architect read.
      const told = (what, verdict, text, { suffix = "", post = step.try } = {}) =>
        Effect.gen(function* () {
          found.push(`### ${what} ${k + 1}: ${verdict}\n\n${text}`);
          c.shows.push(found.at(-1));
          c.heads.push(`${what} ${k + 1}: ${verdict}`);
          if (ticket)
            yield* post(
              `gh-${what.toLowerCase()}-${tag}${suffix}`,
              { returns: S.String },
              comment(input.root, ticket, marker("program", id, m, `${what.toLowerCase()}-${k + 1}${suffix}`), `## ${what} ${k + 1} of milestone ${n}: ${verdict}\n\n${what === "QA" ? text : runLink(c.run.id, "Stand details in T3")}`),
            );
        });
      // Ask ahead while tests are written, then order any missing images at the final revisions.
      let stand;
      const prepare = (suffix) => Effect.gen(function* () {
        const prepared = yield* prepareStand(c, stored, tag + suffix, looked);
        stand = prepared.stand;
        const { build: asked, blocker } = prepared;
        if (!asked?.code) return;
        yield* told("Builds", blocker ? "⛔ builds blocked" : "⚠️ build request failed",
          `\`stack-build\` exited ${asked.code}:\n\n${asked.tail}\n\n${printed(stand, "stack-build")}`, { suffix });
        if (blocker) return done({ stand, up: null, blocker }, false, "the stand's builds are blocked");
      });
      const blocked = yield* prepare("");
      if (blocked) return blocked;
      if (write && !writer) {
        writer = yield* loopOf(c, stored, `e2e-write-${n}`, {
          task: fill(prompts.e2e, {
            write,
            run: testsToRun(run),
            repos: bullets(Object.keys(c.setup.repos).filter((name) => name !== "root").map((name) => `\`${name}\`: \`${c.setup.places[name]}\``)) || "(none: the root is the only repository)",
            task: milestone.task,
            summary: stored.summary ?? "(none)",
          }),
        }, "the end-to-end tests are written");
        stored = writer.stored;
        if (!writer.passed) {
          yield* told("E2E", "❌ the tests were not written", `The loop that writes them did not pass: ${writer.said}`);
          return done({ stand: null, up: null }, false);
        }
        pendingWrite = "";
        if (stand?.head !== rootHead(stored)) {
          const blocked = yield* prepare("-written");
          if (blocked) return blocked;
        }
      }
      if (!looked) return done(null, false);
      if (stand === null) {
        yield* told("Stand", "⛔ there is none", "The root's t3.json has no script named stack-up. The requested stand checks could not run.");
        return done({ stand: null, up: null }, false, "the root has no script `stack-up` to bring its stand up");
      }
      const start = (up) => `\`${stand.up}\` exited ${up.code}` + (up.code === 0 ? "." : `:\n\n${up.tail}`);
      yield* title(`${m} · its stand starts · ${milestone.title}`);
      let up = yield* upOf(c, stand, tag, verify());
      let text = start(up);
      // A start that failed is a defect of the root's code: a new loop repairs its cause, and the stand starts again.
      if (up.code !== 0 && !unchecked("stack-up", up)) {
        yield* standDown(c, `${tag}-red`);
        const head = rootHead(stored);
        const fixed = yield* loopOf(
          c,
          stored,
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
        stored = fixed.stored;
        text += `\n\nThe loop that repairs the start, given that failure: ${fixed.said}`;
        const moved = rootHead(stored) !== head;
        if (!fixed.passed) {
          yield* told("Stand", "❌ its repair did not pass", text);
          return done({ stand, up }, false);
        }
        if (moved) {
          const blocked = yield* prepare("-fixed");
          if (blocked) return blocked;
          if (stand === null) return done({ stand: null, up: null }, false, "the root has no script `stack-up` to bring its stand up");
          up = yield* upOf(c, stand, `${tag}-again`, verify());
          text += `\n\nStarted again from its commit: ${start(up)}`;
        } else {
          // A loop that passed changing nothing found no cause in the code: no build repairs what is not there.
          yield* told("Stand", "⛔ it could not start", `${text}\n\n${printed(stand, "stack-up")}`);
          return done({ stand, up }, false, "its stand did not start, and the loop that repairs it found no cause in the code");
        }
      }
      if (up.addresses) stand = { ...stand, addresses: up.addresses };
      let shown = { stand, up };
      if (unchecked("stack-up", up)) {
        yield* told("Stand", "⛔ it could not start", `${text}\n\n${printed(stand, "stack-up")}`);
        return done({ ...shown, blocker: prerequisite("stack-up", up) }, false, "its stand could not start");
      }
      let failed = up.code !== 0;
      yield* told("Stand", failed ? "❌ it did not start" : "✅ it is up", `${text}\n\n${printed(stand, "stack-up")}`);
      if (!failed && run.mode !== "none") {
        yield* title(`${m} · the end-to-end tests run · ${milestone.title}`);
        let output = "stack-e2e";
        const test = (name) => runE2E(c.run.id, stand, name, names, output, verify());
        let tests = yield* test(`e2e-${tag}`);
        if (tests === null) {
          yield* told("E2E", "⛔ nothing runs them", "The root's t3.json has no script named stack-e2e: the end-to-end tests the owner asked for did not run.");
          return done(shown, false, "the root has no script `stack-e2e` to run its end-to-end tests");
        }
        let fix = "";
        if (tests.code !== 0 && !unchecked("stack-e2e", tests)) {
          const head = rootHead(stored);
          // Existing tests and a rebuilt epic on a new branch need a fresh diagnosis.
          const same = writer?.stored.branch === stored.branch;
          const task = fill(prompts["e2e-red"], {
            run: names.map(quoted).join(" "),
            bare: bare(stand),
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
          stored = fixed.stored;
          fix = `\n\n${same ? "The loop that wrote the tests" : `The repair loop on ${stored.branch}`}, given the failure: ${fixed.said}`;
          const moved = rootHead(stored) !== head;
          writer = fixed;
          if (!fixed.passed || moved) fix += `\n\nFirst run (exit ${tests.code}). ${printed(stand, output)}`;
          if (!fixed.passed) {
            yield* told("E2E", "❌ its repair did not pass", `${tests.tail}${fix}`);
            return done(shown, false);
          }
          // Only a test that changed runs again, its change reviewed: the system on the stand is the one that failed it.
          if (moved) {
            const retry = `e2e-${tag}-again`;
            output = `stack-${retry}`;
            tests = yield* test(retry);
            if (!tests) {
              yield* told("E2E", "⛔ nothing runs them", `The repair left no stack-e2e script.${fix}`);
              return done(shown, false, "the repair left no stack-e2e script");
            }
          }
        }
        if (unchecked("stack-e2e", tests)) {
          yield* told("E2E", "⛔ the end-to-end tests could not run", `\`stack-e2e\` exited ${tests.code}:\n\n${tests.tail}\n\n${printed(stand, output)}${fix}`);
          return done({ ...shown, blocker: prerequisite("stack-e2e", tests, output) }, false, "its end-to-end tests could not run");
        }
        failed = tests.code !== 0;
        pendingRun = failed;
        yield* told(
          "E2E",
          failed ? "❌ the end-to-end tests fail" : "✅ the end-to-end tests pass",
          `\`stack-e2e\` ran ${testsToRun(run)} and exited ${tests.code}.\n\n${tests.tail}\n\n${printed(stand, output)}${fix}`,
        );
      }
      if (!failed && milestone.qa) {
        yield* title(`${m} · QA looks at it · ${milestone.title}`);
        const branch = `qa/${id}/${m}-${k + 1}`;
        const { checks, report, folder, copy, notice, stopped } = yield* capture(c, stored, stand, tag, branch, verify);
        if (stopped) {
          yield* standDown(c, `${tag}-shots`);
          yield* told("QA", "⛔ evidence unavailable", notice);
          stored = { ...stored, disposition: "stopped", outcome: notice };
          return done({ stand: null, up: null }, false);
        }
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
          yield* deliver(`gh-shots-${tag}`, { returns: S.Void }, publish(input.root, copy, branch));
          yield* step(`discard-shots-${tag}`, { returns: S.Void }, discard(copy.path));
          const repo = c.issue.split("/issues/")[0];
          at = `${repo}/blob/${copy.head}/`;
          // Keep a link to every file even if GitHub's comment limit cuts the report short.
          link = `[QA evidence](${repo}/tree/${copy.head})\n\n`;
        }
        const verdict = verdictOf(checks ?? []);
        qa = milestone.qa.filter(({ id }) => !checks?.some((check) => check.id === id && check.state === "pass"));
        failed = verdict === "fail";
        const text = checks ? `${report}\n\n${checks.map((x) => checkLine(x, at, folder)).join("\n")}` : `QA gave no result: ${notice}`;
        yield* told("QA", failed ? "❌ what a user gets falls short of the task" : verdict === "blocked" ? "⛔ required checks incomplete" : "✅ all planned checks passed",
          link + text, { post: copy ? deliver : step.try });
        if (verdict === "blocked")
          return done(shown, false, !checks ? "QA gave no result" : checks.length > 0 ? "QA could not complete all planned checks" : "QA made no check of its stand");
      }
      // An epic that built only part of the milestone is not built again: its stand judged the whole task.
      if (!failed || reworks === REWORKS || stored.rest) return done(shown, failed);
      reworks++;
      // Built again: the stand goes, and so do the issues an epic made, whose work the next build carries on.
      yield* standDown(c, tag);
      if (ticket)
        yield* step.try(
          `gh-rework-${tag}`,
          { returns: S.Array(S.String) },
          abandon(
            input.root,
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
        `\n\n### What the stand showed\n\n${found.join("\n\n")}`;
      const previous = new Map(stored.repos.map((r) => [r.repo, r]));
      ({ built, stored } = yield* build(`/qa${k + 1}`, again, { built, stored }));
      if (stored) stored = { ...stored, repos: stored.repos.map((r) => keepPair(previous.get(r.repo), r)) };
    }
  });

// A writer or repair loop can replace the root after the epic certified its members.
// Wait for the last such change, even when the milestone only writes tests.
export const checkOf = (c, built, stored, build, from) =>
  Effect.gen(function* () {
    const checked = yield* inspect(c, built, stored, build, from);
    const result = checked.stored;
    if (result?.disposition !== "passed") return checked;
    checked.next.base = from?.base ?? rootHead(stored);
    if (checked.shown?.blocker) return checked;
    const repos = result.repos.map((r) => ({ ...r }));
    const root = repos.find((r) => r.repo === "root");
    const members = new Map(checked.next.members);
    const untouched = repos.filter((r) => r !== root && !members.has(r.repo)).map((r) => r.repo);
    const base = checked.next.base;
    const affected = yield* consumers(`build-shared-${c.n}-${checked.next.k}`, root, base, untouched);
    for (const repo of affected) members.set(repo, base);
    const pending = repos.filter((r) => members.has(r.repo) && r.rootHead !== root.head);
    const previous = new Set(pending.map((r) => members.get(r.repo)));
    if (!c.setup.loop && checked.next.approved !== root.head) previous.add(checked.next.approved);
    if (!previous.size) return checked;
    const failures = yield* recheck({
      run: c.run, branch: result.branch, root, pending, tag: `${c.n}-${checked.next.k}`,
      approved: [...previous].map((head) => ({ head })),
    });
    if (!failures.length) return { ...checked, stored: { ...result, repos } };
    // A failed build always needs a decision, even on the first stand failure.
    return { ...checked, failed: false, blocked: null,
      stored: { ...result, repos, disposition: "failed", outcome: failures.join("; ") } };
  });
