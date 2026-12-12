// A milestone's stand (program.mjs): the system brought up from the program's worktrees, on the milestone's branch, by
// the root's `stack-up`, once its build passed and the architect asked for QA or named end-to-end tests to run. Before
// it comes up, its builds are asked for (`stack-build`) and a loop of the root writes the end-to-end tests it names;
// on it those tests run (`stack-e2e`) and QA uses what the milestone built, once, the way a user does, and says whether
// it is what the task asks. A start of the stand that fails goes first to a loop of the root that repairs its cause.
// Where the stand shows the task not done, the milestone is built again from where its build
// ended (`build` of lib/program-build.mjs), unless an epic built only part of it (`rest`): then the milestone did not
// fit one epic. Where the stand could not be checked (the root has no script for it, a stack script lacked what no code
// gives, QA could not look), nothing is built again. What becomes of either is lib/program-merge.mjs's.
import { stat } from "node:fs/promises";
import { isAbsolute, join, relative, resolve } from "node:path";
import { QUIET, SESSION_TIMEOUT, existingWorktree } from "./sessions.mjs";
import { abandon, comment, gh, madeBy, marker } from "./github.mjs";
import { live } from "./live.mjs";
import { Ran, tagOf } from "./program-keys.mjs";
import { bare, buildsOf, doors, printed, quoted, scriptOn, standDown, standFor, upOf } from "./program-stack.mjs";
import { LOOP, LoopResult, Tree, bullets, child, fill, git, loopLimits, loopPassed, readResult, tree } from "./shell.mjs";
import { READ_RETRY, step } from "./step.mjs";

const { agent, title } = T3;
const S = Schema;

const QA = { instanceId: "codex-coder", model: "gpt-6.1-terra", options: [{ id: "reasoningEffort", value: "medium" }] };
const REWORKS = 2; // builds of a milestone again after its stand showed its task not done
// A script cut short, or one that lacked an access, a budget or a tool of the host, gave no verdict on the work.
const unchecked = (r) => r.timedOut || r.code === 75;
const State = S.Literals(["pass", "fail", "blocked"]);
const QaResult = S.Struct({
  checks: S.Array(S.Struct({ expected: S.String, state: State, seen: S.String, shot: S.String })),
  report: S.String,
});
// What QA's checks say of the milestone. A QA that made none looked at nothing: the stand was not checked.
export const verdictOf = (checks) =>
  checks.some((x) => x.state === "fail") ? "fail" : checks.length > 0 && checks.every((x) => x.state === "pass") ? "pass" : "blocked";

const rootHead = (stored) => stored.repos.find((r) => r.repo === "root")?.head;

// A stand uses the worktrees, so they must still hold the commits its build returned.
const standHeads = (places, stored, rechecking) =>
  Effect.gen(function* () {
    const at = {};
    for (const { repo, head } of stored.repos) {
      const path = places[repo];
      const branch = yield* git(path, "branch", "--show-current");
      const current = yield* tree(path);
      if (branch !== stored.branch || current.dirty || (!rechecking && current.head !== head))
        return yield* Effect.fail(new Error(`Expected a clean ${stored.branch} in ${path}${rechecking ? "" : ` at ${head}`}, found ${branch || "detached HEAD"} at ${current.head} with ${current.dirty} uncommitted paths.`));
      at[repo] = current.head;
    }
    return at;
  });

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
      { project: c.input.root, worktree: root, base, ...loopLimits(c.input.epic), ...input, ...(ticket ? { issue: ticket } : {}), ...(c.input.thread ? { watcher: c.input.thread } : {}) },
    );
    const result = yield* step(
      `${name}/result`,
      { returns: S.NullOr(LoopResult), retry: READ_RETRY },
      readResult(loop.runId, LoopResult),
    );
    const { head, dirty } = yield* step(`${name}/head`, { returns: Tree }, tree(root));
    const passed = loopPassed(result) && result.head === head && dirty === 0;
    const said = [
      result ? result.outcome : `its run ${loop.runId} ${loop.outcome} with no result`,
      result?.summary,
      loopPassed(result) && result.head !== head && `The reviewed head ${result.head} differs from the worktree HEAD ${head}.`,
      dirty && `The worktree has ${dirty} uncommitted paths.`,
    ].filter(Boolean).join("\n\n");
    return {
      runId: loop.runId, passed, said,
      stored: {
        ...stored,
        ...(!passed && { disposition: "stopped", outcome: `${name} did not pass. ${said}` }),
        repos: stored.repos.map((r) => (r.repo === "root" ? { ...r, head } : r)),
      },
    };
  });

// The evidence of a run of QA on GitHub: the `files` its checks name, of its folder and no other file of it, a commit
// of its own on the branch `branch` of the root's remote, apart from the work. `{ at, files }`: the address the files
// are under, and those of them that are files of the folder, which alone went there.
const publish = (root, folder, files, branch) =>
  Effect.gen(function* () {
    const there = yield* Effect.promise(() => Promise.all(files.map((file) => stat(join(folder, file)).then((s) => s.isFile(), () => false))));
    files = files.filter((_, i) => there[i]);
    yield* git(folder, "init", "-q");
    if (files.length > 0) yield* git(folder, "add", "--", ...files);
    yield* git(folder, "commit", "-q", "--allow-empty", "-m", `QA evidence: ${branch}`);
    yield* git(folder, "push", "-q", yield* git(root, "remote", "get-url", "origin"), `HEAD:refs/heads/${branch}`);
    return { at: `${yield* gh(root, "repo", "view", "--json", "url", "--jq", ".url")}/blob/${branch}/`, files };
  });
// The evidence file a check names, as its path under `folder`; null when it names none, or one outside the folder
// or of the folder's own git.
const shotOf = (c, folder) => {
  const file = c.shot ? relative(folder, resolve(folder, c.shot)) : "";
  return file && file !== ".." && !file.startsWith("../") && !file.startsWith(".git") && !isAbsolute(file) ? file : null;
};
// A check as the owner and the next session read it: its evidence named in `folder`, for a session to open, and
// shown or linked where GitHub has it (`published`: the address and the files there).
const checkLine = (c, published, folder) => {
  const file = shotOf(c, folder);
  const at = published?.files.includes(file) ? published.at + encodeURI(file) : null;
  const shot = !file ? "" : ` (\`${join(folder, file)}\`)` + (!at ? "" : /\.(png|jpe?g|gif|webp)$/i.test(file) ? `\n\n  ![${file}](${at}?raw=true)` : ` ([${file}](${at}))`);
  return `- ${{ pass: "✅", fail: "❌", blocked: "⛔" }[c.state]} ${c.expected}: ${c.seen}${shot}`;
};

// What becomes of a milestone whose build passed and whose plan has `qa` or `e2e`, from the run's context `c`. The
// builds of its stand are asked for, the root's loop writes the end-to-end tests the plan names, the stand comes up,
// the tests named run on it and QA looks at it. A start that fails goes to a new loop of the root, which repairs its
// cause with a test that fails first; when it passed and moved the root, the stand comes up once more from its
// commit. A test that fails goes back to the loop that wrote it, with the stand up: a fault of the test is repaired
// there and the tests run again. A run of that loop that did not pass left tests no review let through: they are not
// run before another one, reviewed from where it began, has passed. While the stand shows the task not done, the
// milestone is built again from the branch its build ended on (`build`), REWORKS times at most; not when an epic left a
// `rest`: the milestone did not fit one epic. A stand
// that could not be checked builds nothing again: `blocked` says what stood in the way. `next` is where a check of the
// work goes on (`from`) once the owner repaired what failed it or stood in the way, with what they committed on its
// branch meanwhile, its count of builds again kept.
// `{ built, stored, shown, failed, blocked, next }`: the last build and its result, its stand as it was left (up for
// the owner; null when none came up), and whether the last one showed the task not done. What every stand showed, and
// each of its results in a line, joins `shows` and `heads` of `c`.
export const checkOf = (c, built, stored, build, from = { k: 0, writer: null, reworks: 0 }) =>
  Effect.gen(function* () {
    const { input, id, n, m, milestone, ticket, prompts } = c;
    const write = milestone.e2e?.write.trim() ?? ""; // the end-to-end tests to write
    const names = milestone.e2e?.run ?? []; // those to run on the stand
    let writer = from.writer; // the last run of the loop that writes the end-to-end tests (`loopOf`)
    let reworks = from.reworks; // the times the milestone was built again
    let changes = from.changes ?? [];
    for (let k = from.k; ; k++) {
      const done = (shown, failed, blocked = null) => ({ built, stored, shown, failed, blocked, next: { k: k + 1, writer, reworks, changes } });
      const looked = milestone.qa === true || names.length > 0;
      if ((!looked && !write) || stored?.disposition !== "passed") return done(null, false);
      const tag = `${n}-${k + 1}`;
      // Only an explicit "again" admits new commits. The owner sees these changes before a merge.
      const rechecking = k === from.k && k > 0;
      const now = yield* step(`heads-${tag}`, { returns: S.Record(S.String, S.String) }, standHeads(c.setup.places, stored, rechecking));
      if (rechecking) {
        const moved = stored.repos.filter((r) => r.head !== now[r.repo]);
        changes = [...changes, ...moved.map((r) => `${r.repo}: ${r.head} → ${now[r.repo]}`)];
        stored = { ...stored, repos: stored.repos.map((r) => ({ ...r, head: now[r.repo] })) };
      }
      const found = []; // what this stand showed, for the run that builds the milestone again
      // On the milestone's issue and in what the owner and the next architect read.
      const told = (what, verdict, text) =>
        Effect.gen(function* () {
          found.push(`### ${what} ${k + 1}: ${verdict}\n\n${text}`);
          c.shows.push(found.at(-1));
          c.heads.push(`${what} ${k + 1}: ${verdict}`);
          if (ticket)
            yield* step.try(
              `gh-${what.toLowerCase()}-${tag}`,
              { returns: S.String },
              comment(input.root, ticket, marker("program", id, m, `${what.toLowerCase()}-${k + 1}`), `## ${what} ${k + 1} of milestone ${n}: ${verdict}\n\n${text}`),
            );
        });
      let stand = yield* standFor(c, stored, tag);
      // The builds start now and are not waited for: the stand's start finds them done, or waits for the rest.
      const asked = stand && looked ? yield* step(`stand-build-${tag}`, { returns: S.NullOr(Ran) }, buildsOf(stand)) : null;
      if (asked && asked.code !== 0) yield* told("Builds", "⚠️ not asked for ahead", `\`stack-build\` exited ${asked.code}, so the stand's start asks for them itself:\n\n${asked.tail}\n\n${printed(stand, "stack-build")}`);
      if (write && !writer) {
        writer = yield* loopOf(c, stored, `e2e-write-${n}`, {
          task: fill(prompts.e2e, {
            write,
            run: names.map((name) => `\`${name}\``).join(", ") || "(none)",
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
        stand = yield* standFor(c, stored, `${tag}-written`);
      }
      if (!looked) return done(null, false);
      if (stand === null) {
        yield* told("Stand", "⛔ there is none", "The root's t3.json has no script named stack-up: what was to be looked at on the stand (the end-to-end tests named, QA) was not.");
        return done({ stand: null, up: null }, false, "the root has no script `stack-up` to bring its stand up");
      }
      const start = (up) => `\`${stand.up}\` exited ${up.code}` + (up.code === 0 ? "." : `:\n\n${up.tail}`);
      yield* title(`${m} · its stand starts · ${milestone.title}`);
      let up = yield* upOf(c, stand, tag);
      let text = start(up);
      // A start that failed is a defect of the root's code: a new loop repairs its cause, and the stand starts again.
      if (up.code !== 0 && !unchecked(up)) {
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
              stop: stand.down ? `${bare(stand)} ${quoted(stand.down)}` : "# t3.json has no stack-down: stop what the start left by hand",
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
          const down = yield* standDown(c, `${tag}-red`);
          if (down) return done({ stand, up }, false, "the old stand could not be stopped");
          stand = yield* standFor(c, stored, `${tag}-fixed`);
          if (stand === null) return done({ stand: null, up: null }, false, "the root has no script `stack-up` to bring its stand up");
          up = yield* upOf(c, stand, `${tag}-again`);
          text += `\n\nStarted again from its commit: ${start(up)}`;
        } else {
          // A loop that passed changing nothing found no cause in the code: no build repairs what is not there.
          yield* told("Stand", "⛔ it could not start", `${text}\n\n${printed(stand, "stack-up")}`);
          return done({ stand, up }, false, "its stand did not start, and the loop that repairs it found no cause in the code");
        }
      }
      const shown = { stand, up };
      if (unchecked(up)) {
        yield* told("Stand", "⛔ it could not start", `${text}\n\n${printed(stand, "stack-up")}`);
        return done(shown, false, "its stand could not start");
      }
      let failed = up.code !== 0;
      yield* told("Stand", failed ? "❌ it did not start" : "✅ it is up", `${text}\n\n${printed(stand, "stack-up")}`);
      if (!failed && names.length > 0) {
        yield* title(`${m} · the end-to-end tests run · ${milestone.title}`);
        let tests = yield* live(`e2e-${tag}`, { returns: S.NullOr(Ran) }, (prints) => scriptOn(stand, "stack-e2e", names, prints));
        if (tests === null) {
          yield* told("E2E", "⛔ nothing runs them", "The root's t3.json has no script named stack-e2e: the end-to-end tests the owner asked for did not run.");
          return done(shown, false, "the root has no script `stack-e2e` to run its end-to-end tests");
        }
        let fix = "";
        if (tests.code !== 0 && !unchecked(tests) && writer !== null) {
          const head = rootHead(stored);
          const fixed = yield* loopOf(c, stored, `e2e-fix-${tag}`, {
            continue: writer.runId,
            task: fill(prompts["e2e-red"], {
              run: names.map(quoted).join(" "),
              bare: bare(stand),
              stack: doors(stand),
              out: tests.tail,
            }),
          }, "the end-to-end tests are repaired");
          stored = fixed.stored;
          fix = `\n\nThe loop that wrote the tests, given the failure: ${fixed.said}`;
          const moved = rootHead(stored) !== head;
          writer = fixed;
          if (!fixed.passed) {
            yield* told("E2E", "❌ its repair did not pass", `${tests.tail}${fix}`);
            return done(shown, false);
          }
          // Only a test that changed runs again, its change reviewed: the system on the stand is the one that failed it.
          if (moved) {
            tests = yield* live(`e2e-${tag}-again`, { returns: S.NullOr(Ran) }, (prints) => scriptOn(stand, "stack-e2e", names, prints));
            if (!tests) {
              yield* told("E2E", "⛔ nothing runs them", `The repair left no stack-e2e script.${fix}`);
              return done(shown, false, "the repair left no stack-e2e script");
            }
          }
        }
        if (unchecked(tests)) {
          yield* told("E2E", "⛔ the end-to-end tests could not run", `\`stack-e2e\` exited ${tests.code}:\n\n${tests.tail}\n\n${printed(stand, "stack-e2e")}${fix}`);
          return done(shown, false, "its end-to-end tests could not run");
        }
        failed = tests.code !== 0;
        yield* told(
          "E2E",
          failed ? "❌ the end-to-end tests fail" : "✅ the end-to-end tests pass",
          `\`stack-e2e\` of ${names.map((name) => `\`${name}\``).join(", ")} exited ${tests.code}:\n\n${tests.tail}\n\n${printed(stand, "stack-e2e")}${fix}`,
        );
      }
      if (!failed && milestone.qa === true) {
        yield* title(`${m} · QA looks at it · ${milestone.title}`);
        const folder = stand.env.EPIC_EVIDENCE;
        const checked = yield* agent.try(`qa-${tag}`, {
          project: input.root,
          workspace: existingWorktree(stand.cwd, stored.branch),
          model: input.qa ?? QA,
          title: `${c.headline} · QA ${tag}`,
          timeout: SESSION_TIMEOUT,
          quiet: QUIET,
          returns: QaResult,
          brief: fill(prompts.qa, {
            task: milestone.task,
            summary: stored.summary ?? "(none)",
            branch: c.branch,
            places: bullets(Object.entries(c.setup.places).map(([name, path]) => `\`${name}\`: \`${path}\``)),
            stack: doors(stand),
            evidence: folder,
            quiet: QUIET,
            timeout: SESSION_TIMEOUT,
          }),
        });
        // A QA that gave no result looked at nothing: the stand was not checked.
        const verdict = checked.outcome === "done" ? verdictOf(checked.value.checks) : "blocked";
        failed = verdict === "fail";
        let text = `QA gave no result: ${checked.reason}`;
        if (checked.outcome === "done") {
          const files = [...new Set(checked.value.checks.map((x) => shotOf(x, folder)).filter(Boolean))];
          const at =
            c.issue && files.length > 0
              ? yield* step.try(`gh-shots-${tag}`, { returns: S.Struct({ at: S.String, files: S.Array(S.String) }) }, publish(input.root, folder, files, `qa/${id}/${m}-${k + 1}`))
              : null;
          text =
            `${checked.value.report}\n\n${checked.value.checks.map((x) => checkLine(x, at?.outcome === "done" ? at.value : null, folder)).join("\n")}` +
            (at?.outcome === "failed" ? `\n\nThe evidence did not reach GitHub: ${at.reason}` : "");
        }
        yield* told("QA", failed ? "❌ what a user gets falls short of the task" : verdict === "blocked" ? "⛔ it could not look" : "✅ what a user gets is what the task asks", text);
        if (verdict === "blocked")
          return done(shown, false, checked.outcome !== "done" ? "QA gave no result" : checked.value.checks.length > 0 ? "QA could not look at its stand" : "QA made no check of its stand");
      }
      // An epic that built only part of the milestone is not built again: its stand judged the whole task.
      if (!failed || reworks === REWORKS || stored.rest) return done(shown, failed);
      reworks++;
      // Built again: the stand goes, and so do the issues an epic made, whose work the next build carries on.
      if (yield* standDown(c, tag)) return done(shown, true);
      if (ticket)
        yield* step.try(
          `gh-rework-${tag}`,
          { returns: S.Array(S.String) },
          abandon(
            input.root,
            ticket,
            marker("program", id, m, `rework-${k + 1}`),
            madeBy("epic", built.runId),
            `## Milestone ${n} is built again\n\nIts stand showed the task not done. The work of ` +
              `\`${stored.branch}\` is carried on, on this issue; the issues an epic made for it are closed.`,
          ),
        );
      const again =
        `## Built again\n\nThis milestone was built on \`${stored.branch}\`, and its review passed, but the running ` +
        `system on its stand showed its task not done. The work goes on from that branch: build what is missing or ` +
        `wrong, keep what holds.\n\n### What was built\n\n${stored.summary ?? "(no summary)"}` +
        `\n\n### What the stand showed\n\n${found.join("\n\n")}`;
      ({ built, stored } = yield* build(`/qa${k + 1}`, again, { built, stored }));
    }
  });
