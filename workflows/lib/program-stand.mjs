// A milestone's stand (program.mjs): the system brought up from the program's worktrees, on the milestone's branch, by
// the root's `stack-up`, once its epic passed and the architect asked for QA or for end-to-end tests. Before it comes
// up, its builds are asked for (`stack-build`) and a loop of the root writes the end-to-end tests the architect named;
// on it those tests run (`stack-e2e`) and QA checks, in pictures, that what a user sees is what the milestone's task
// asks. Where the stand shows the task not done, the milestone is built again by a new epic from where the one before
// ended.
import { tmpdir } from "node:os";
import { join } from "node:path";
import { abandon, comment, gh, madeBy, marker } from "./github.mjs";
import { child } from "./persist.mjs";
import { LOOP, Ran } from "./program-keys.mjs";
import { epicOf } from "./program-resume.mjs";
import { LoopResult, Stand, fill, git, onStand, resultOf, scriptsOf, standOf } from "./shell.mjs";

const { step, agent } = T3;
const S = Schema;

const QA = { instanceId: "codex-coder", model: "gpt-6.1-terra", options: [{ id: "reasoningEffort", value: "medium" }] };
const SESSION_TIMEOUT = "1 hour";
const QUIET = "10 minutes";
const REWORKS = 2; // epics that build a milestone again after its stand showed its task not done
const FIX_ROUNDS = 4; // the rounds of the loop that wrote the end-to-end tests, given a test that failed on the stand
// What the stack scripts keep of the server's environment.
const STACK_ENV = ["PATH", "HOME", "USER", "LOGNAME", "SHELL", "LANG", "LC_ALL", "TZ", "TMPDIR", "DOCKER_HOST", "XDG_RUNTIME_DIR"];
// What `stack-build` keeps besides: the GitHub token its push asks for the builds with. It pushes and ends, so nothing
// that lives on the stand carries the token.
const BUILD_ENV = ["GITHUB_TOKEN", "GH_TOKEN"];
const kept = (names) => Object.fromEntries(names.filter((name) => name in process.env).map((name) => [name, process.env[name]]));
export const Checked = S.Struct({
  verdict: S.Literals(["pass", "fail"]),
  checks: S.Array(S.Struct({ expected: S.String, state: S.Literals(["pass", "fail"]), seen: S.String, shot: S.String })),
  report: S.String,
});

// QA's limit of time, after its prompt and not in it: a run on an older version of this file reads the newer prompt,
// and a value the prompt named that this file did not give would fail it.
const qaTime =
  `\n\n## Your time\n\nThis session ends ${SESSION_TIMEOUT} after its start, whatever it has done: a result not ` +
  "submitted by then is lost, and the run goes on without it.";

// The stand of a milestone's epic, from the worktrees it built in; null when the root has no `stack-up`. Read in the
// root's worktree, which is on the epic's branch until the milestone is merged or dropped: that branch may hold stack
// scripts the root's checkout does not. The stack gets a bare environment, not the server's: what it starts would
// carry the server's secrets, where a session that looks at a process finds them. A secret the system needs is the
// script's own to load.
const standOfEpic = (setup, epic) =>
  Effect.map(scriptsOf(setup.places.root), (scripts) => {
    const command = (script) => scripts.find((s) => s.name === script)?.command ?? null;
    if (command("stack-up") === null) return null;
    const id = epic.replace(/^epic\//, "");
    const env = {
      ...kept(STACK_ENV),
      EPIC_ID: id,
      EPIC_ROOT: setup.places.root,
      EPIC_EVIDENCE: join(tmpdir(), `epic-${id}`),
      ...Object.fromEntries(Object.keys(setup.repos).map((name) => [`EPIC_REPO_${name.toUpperCase().replace(/[^A-Z0-9]/g, "_")}`, setup.places[name]])),
    };
    return { cwd: setup.places.root, env, up: command("stack-up"), down: command("stack-down") };
  });
const ran = (stand, command) => Effect.map(onStand(stand, command), (r) => ({ code: r.code, tail: r.out.slice(-3000) }));
// A word of a `sh -c` line: a name the architect gave reaches the shell as one argument, whatever it holds.
export const quoted = (word) => `'${word.replaceAll("'", `'\\''`)}'`;
// The root's script `name` run on the stand, with `args`; null when its t3.json has none. Read when it runs: the loop
// that writes the end-to-end tests may write the script that runs them.
const scriptOn = (stand, name, args = []) =>
  Effect.flatMap(scriptsOf(stand.cwd), (scripts) => {
    const command = scripts.find((s) => s.name === name)?.command;
    return command ? ran(stand, [command, ...args.map(quoted)].join(" ")) : Effect.succeed(null);
  });

// The stand of the epic result `stored`, kept for `onEnd`, which stops it when the run is cancelled; null when the
// root has no `stack-up`.
const standFor = (c, stored, tag) =>
  Effect.gen(function* () {
    const stand = yield* step(`stack-${tag}`, { returns: S.NullOr(Stand) }, standOfEpic(c.setup, stored.branch));
    if (stand !== null) yield* step(`stand-${tag}`, { returns: S.Void }, Effect.asVoid(standOf(c.run.id).set(stand)));
    return stand;
  });
const upOf = (stand, tag) => step(`stand-up-${tag}`, { returns: Ran }, ran(stand, stand.up));
// That stand brought up: `{ stand, up }`, both null when the root has no `stack-up`.
export const standUp = (c, stored, tag) =>
  Effect.gen(function* () {
    const stand = yield* standFor(c, stored, tag);
    return { stand, up: stand && (yield* upOf(stand, tag)) };
  });
export const standDown = ({ stand, up }, tag) =>
  up && stand.down ? Effect.asVoid(step(`stand-down-${tag}`, { returns: Ran }, ran(stand, stand.down))) : Effect.void;

// A run of the loop that writes the milestone's end-to-end tests, in the root's worktree on the milestone's branch,
// reviewed from where that branch stands: `{ runId, passed, said }`, and the epic's result with the root at the commit
// the loop left. Kept as the run a cancel of the program ends (`epicOf`).
const loopOf = (c, stored, name, input) =>
  Effect.gen(function* () {
    const { run, id, n, m, issue, ticket, setup } = c;
    const root = setup.places.root;
    const base = yield* step(`${name}/base`, { returns: S.String }, git(root, "rev-parse", "HEAD"));
    const loop = yield* child(
      name,
      run.id,
      LOOP,
      `${run.id}/${name}`,
      { project: c.input.root, worktree: root, base, ...input, ...(ticket ? { issue: ticket } : {}), ...(c.input.thread ? { watcher: c.input.thread } : {}) },
      { runId: run.id, cwd: c.input.root, issue, thread: c.input.thread, where: `The end-to-end tests of milestone ${n} of the program ${id} are written in ${root}, on ${stored.branch}.` },
      (runId) =>
        Effect.flatMap(step(`${name}/kept`, { returns: S.Void }, Effect.asVoid(epicOf(run.id).set(runId))), () => T3.title(`${m} · e2e ${runId} · ${c.milestone.title}`)),
    );
    const result = yield* step(
      `${name}/result`,
      { returns: S.NullOr(LoopResult) },
      Effect.map(resultOf(loop.runId, LoopResult).get, (found) => (Option.isSome(found) ? found.value : null)),
    );
    const head = yield* step(`${name}/head`, { returns: S.String }, git(root, "rev-parse", "HEAD"));
    return {
      runId: loop.runId,
      passed: ["passed", "accepted"].includes(result?.disposition),
      said: result ? `${result.outcome}\n\n${result.summary ?? ""}`.trim() : `its run ${loop.runId} ${loop.outcome} with no result`,
      stored: { ...stored, repos: stored.repos.map((r) => (r.repo === "root" ? { ...r, head } : r)) },
    };
  });

// The pictures of a run of QA on GitHub: its folder, a commit of its own on the branch `branch` of the root's remote,
// apart from the work. The address the files are under.
const publish = (root, folder, branch) =>
  Effect.gen(function* () {
    yield* git(folder, "init", "-q");
    yield* git(folder, "add", "-A");
    yield* git(folder, "commit", "-q", "-m", `QA pictures: ${branch}`);
    yield* git(folder, "push", "-q", yield* git(root, "remote", "get-url", "origin"), `HEAD:refs/heads/${branch}`);
    return `${yield* gh(root, "repo", "view", "--json", "url", "--jq", ".url")}/blob/${branch}/`;
  });
// A check as the owner reads it: with its picture shown where GitHub has it, else named in `folder`.
const checkLine = (c, at, folder) => {
  const shot = !c.shot ? "" : !at ? ` (\`${join(folder, c.shot)}\`)` : /\.(png|jpe?g|gif|webp)$/i.test(c.shot) ? `\n\n  ![${c.shot}](${at}${c.shot}?raw=true)` : ` ([${c.shot}](${at}${c.shot}))`;
  return `- ${c.state === "pass" ? "✅" : "❌"} ${c.expected}: ${c.seen}${shot}`;
};

// What becomes of a milestone whose epic passed and whose plan has `qa` or `e2e`, from the run's context `c`. The
// builds of its stand are asked for, the root's loop writes the end-to-end tests the plan names, the stand comes up,
// the tests named run on it and QA looks at it. A test that fails goes back to the loop that wrote it, with the stand
// up: a fault of the test is repaired there and the tests run again. While the stand shows the task not done, a new
// epic builds the milestone again from the branch the one before ended on (`build`), REWORKS times at most.
// `{ built, stored, shown, seen, failed }`: the last epic and its result, its stand as it was left (up for the owner;
// null when none came up), what every stand showed, and whether the last one showed the task not done.
export const checkOf = (c, built, stored, build) =>
  Effect.gen(function* () {
    const { input, id, n, m, milestone, ticket, prompts } = c;
    const write = milestone.e2e?.write.trim() ?? ""; // the end-to-end tests to write
    const names = milestone.e2e?.run ?? []; // those to run on the stand
    const seen = [];
    let writer = null; // the loop that wrote the end-to-end tests
    for (let k = 0; ; k++) {
      const done = (shown, failed) => ({ built, stored, shown, seen: seen.join("\n\n"), failed });
      if ((milestone.qa !== true && names.length === 0 && !write) || stored?.disposition !== "passed") return done(null, false);
      const tag = `${n}-${k + 1}`;
      const found = []; // what this stand showed, for the epic that builds the milestone again
      // On the milestone's issue and in what the owner and the next architect read.
      const told = (what, verdict, text) =>
        Effect.gen(function* () {
          found.push(`### ${what} ${k + 1}: ${verdict}\n\n${text}`);
          seen.push(found.at(-1));
          if (ticket)
            yield* step.try(
              `gh-${what.toLowerCase()}-${tag}`,
              { returns: S.String },
              comment(input.root, ticket, marker("program", id, m, `${what.toLowerCase()}-${k + 1}`), `## ${what} ${k + 1} of milestone ${n}: ${verdict}\n\n${text}`),
            );
        });
      const stand = yield* standFor(c, stored, tag);
      if (stand === null) {
        if (names.length === 0) return done({ stand: null, up: null }, false);
        yield* told("E2E", "❌ no stand to run on", "The root's t3.json has no script named stack-up: the end-to-end tests the owner asked for did not run.");
        return done({ stand: null, up: null }, true);
      }
      // The builds start now and are not waited for: the stand's start finds them done, or waits for the rest.
      const asked = yield* step(`stand-build-${tag}`, { returns: S.NullOr(Ran) }, scriptOn({ ...stand, env: { ...stand.env, ...kept(BUILD_ENV) } }, "stack-build"));
      if (asked && asked.code !== 0) yield* told("Builds", "⚠️ not asked for ahead", `\`stack-build\` exited ${asked.code}, so the stand's start asks for them itself:\n\n${asked.tail}`);
      if (write && writer === null) {
        const wrote = yield* loopOf(c, stored, `e2e-write-${n}`, {
          task: fill(prompts.e2e, { write, run: names.map((name) => `\`${name}\``).join(", ") || "(none)", task: milestone.task, summary: stored.summary ?? "(none)" }),
        });
        stored = wrote.stored;
        if (!wrote.passed) {
          yield* told("E2E", "❌ the tests were not written", `The loop that writes them did not pass: ${wrote.said}`);
          return done(null, true);
        }
        writer = wrote.runId;
      }
      // Tests written and none named to run: no stand comes up for them.
      if (milestone.qa !== true && names.length === 0) return done(null, false);
      const shown = { stand, up: yield* upOf(stand, tag) };
      let failed = shown.up.code !== 0;
      if (failed) yield* told("Stand", "❌ it did not start", `\`${stand.up}\` exited ${shown.up.code}:\n\n${shown.up.tail}`);
      if (!failed && names.length > 0) {
        let tests = yield* step(`e2e-${tag}`, { returns: S.NullOr(Ran) }, scriptOn(stand, "stack-e2e", names));
        if (tests === null) {
          yield* told("E2E", "❌ nothing runs them", "The root's t3.json has no script named stack-e2e: the end-to-end tests the owner asked for did not run.");
          return done(shown, true);
        }
        let fix = "";
        if (tests.code !== 0 && writer !== null) {
          const head = stored.repos.find((r) => r.repo === "root")?.head;
          const fixed = yield* loopOf(c, stored, `e2e-fix-${tag}`, {
            continue: writer,
            rounds: FIX_ROUNDS,
            task: fill(prompts["e2e-red"], {
              run: names.map(quoted).join(" "),
              env: Object.entries(stand.env).filter(([name]) => name.startsWith("EPIC_")).map(([name, value]) => `${name}=${quoted(value)}`).join(" "),
              stack: shown.up.tail,
              out: tests.tail,
            }),
          });
          stored = fixed.stored;
          fix = `\n\nThe loop that wrote the tests, given the failure: ${fixed.said}`;
          // Only a test that changed runs again: the system on the stand is the one that failed it.
          if (stored.repos.find((r) => r.repo === "root")?.head !== head) tests = yield* step(`e2e-${tag}-again`, { returns: Ran }, scriptOn(stand, "stack-e2e", names));
        }
        failed = tests.code !== 0;
        yield* told(
          "E2E",
          failed ? "❌ the end-to-end tests fail" : "✅ the end-to-end tests pass",
          `\`stack-e2e\` of ${names.map((name) => `\`${name}\``).join(", ")} exited ${tests.code}:\n\n${tests.tail}${fix}`,
        );
      }
      if (!failed && milestone.qa === true) {
        const folder = stand.env.EPIC_EVIDENCE;
        const checked = yield* agent.try(`qa-${tag}`, {
          project: input.root,
          workspace: { type: "existing_worktree", worktreePath: stand.cwd, branch: stored.branch },
          model: input.qa ?? QA,
          title: `${c.headline} · QA ${tag}`,
          timeout: SESSION_TIMEOUT,
          quiet: QUIET,
          returns: Checked,
          brief: fill(prompts.qa, { task: milestone.task, summary: stored.summary ?? "(none)", stack: shown.up.tail, evidence: folder, quiet: QUIET }) + qaTime,
        });
        // A QA that gave no result found nothing: the milestone goes on as its epic ended, and the issue says so.
        failed = checked.outcome === "done" && checked.value.verdict === "fail";
        let text = `QA gave no result: ${checked.reason}`;
        if (checked.outcome === "done") {
          const at = c.issue ? yield* step.try(`gh-shots-${tag}`, { returns: S.String }, publish(input.root, folder, `qa/${id}/${m}-${k + 1}`)) : null;
          text =
            `${checked.value.report}\n\n${checked.value.checks.map((x) => checkLine(x, at?.outcome === "done" ? at.value : null, folder)).join("\n")}` +
            (at?.outcome === "failed" ? `\n\nThe pictures did not reach GitHub: ${at.reason}` : "");
        }
        yield* told("QA", failed ? "❌ what a user sees falls short of the task" : "✅ what a user sees is what the task asks", text);
      }
      if (!failed || k === REWORKS) return done(shown, failed);
      // Built again: the stand goes, and so do the issues of the epic before, whose work the next one carries on.
      yield* standDown(shown, tag);
      if (ticket)
        yield* step.try(
          `gh-rework-${tag}`,
          { returns: S.Array(S.String) },
          abandon(
            input.root,
            ticket,
            marker("program", id, m, `rework-${k + 1}`),
            madeBy("epic", built.runId),
            `## Milestone ${n} is built again\n\nIts stand showed the task not done. A new epic carries on the ` +
              `work of \`${stored.branch}\`, on this issue; the issues of the epic before it are closed.`,
          ),
        );
      const task =
        `${milestone.task}\n\n## Built again\n\nAn epic built this milestone on \`${stored.branch}\`, and its loops passed, ` +
        `but the running system on its stand showed the task above not done. This epic starts from that ` +
        `branch: build what is missing or wrong, keep what holds.\n\n### What was built\n\n${stored.summary ?? "(no summary)"}` +
        `\n\n### What the stand showed\n\n${found.join("\n\n")}`;
      ({ built, stored } = yield* build(`/qa${k + 1}`, task, stored.branch));
    }
  });
