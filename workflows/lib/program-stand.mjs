// A milestone's stand (program.mjs): the system brought up from the program's worktrees, on the milestone's branch, by
// the root's `stack-up`, once its build passed and the architect asked for QA or for end-to-end tests. Before it comes
// up, its builds are asked for (`stack-build`) and a loop of the root writes the end-to-end tests the architect named;
// on it those tests run (`stack-e2e`) and QA uses what the milestone built, once, the way a user does, and says whether
// it is what the task asks. A start of the stand that fails goes first to a loop of the root that repairs its cause.
// Where the stand shows the task not done, the milestone is built again from where its build
// ended (`build` of lib/program-build.mjs), unless an epic built only part of it (`rest`): then the milestone did not fit one epic, and the owner is
// asked. Where the stand could not be checked (a stack script lacked what no code gives, QA could not look), nothing
// is built again: the owner is asked.
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve } from "node:path";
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
const REWORKS = 2; // builds of a milestone again after its stand showed its task not done
const FIX_ROUNDS = 4; // the rounds of a loop that repairs what failed on the stand: a test, its start
// What the stack scripts keep of the server's environment.
const STACK_ENV = ["PATH", "HOME", "USER", "LOGNAME", "SHELL", "LANG", "LC_ALL", "TZ", "TMPDIR", "DOCKER_HOST", "XDG_RUNTIME_DIR"];
// What `stack-build` keeps besides: the GitHub token its push asks for the builds with. It pushes and ends, so nothing
// that lives on the stand carries the token.
const BUILD_ENV = ["GITHUB_TOKEN", "GH_TOKEN"];
// A stack script's exit when it lacks what no code of the repositories gives: an access, a budget, a tool of the host.
const BLOCKED = 75;
const kept = (names) => Object.fromEntries(names.filter((name) => name in process.env).map((name) => [name, process.env[name]]));
export const Checked = S.Struct({
  verdict: S.Literals(["pass", "fail", "blocked"]),
  checks: S.Array(S.Struct({ expected: S.String, state: S.Literals(["pass", "fail", "blocked"]), seen: S.String, shot: S.String })),
  report: S.String,
});

// QA's limit of time and its third state, after its prompt and not in it: a run on an older version of this file
// reads the newer prompt, and a value the prompt named that this file did not give, or a state its schema does not
// take, would fail it.
const qaMore =
  "\n\n## When you cannot look\n\nA check has a third `state`, `blocked`: you could not look at all, and the system " +
  "is not what stopped you. What you look with does not start (your browser), the file of the stand's start is not " +
  "there, or a door asks for a login the start did not print. In `seen`, what stopped you, in its own words (the " +
  "error, the page). Repair nothing and look for no way around: when your browser does not start, every check that " +
  "needs it is blocked, and you go on with the others. The `verdict` is then `blocked`, unless a check fails; the `report` says what is missing for " +
  "you to look." +
  `\n\n## Your time\n\nThis session ends ${SESSION_TIMEOUT} after its start, whatever it has done: a result not ` +
  "submitted by then is lost, and the run goes on without it.";

// The stand of a milestone, named after the branch it was built on (`epic/<id>`, `milestone/<id>-m<n>`), from the
// worktrees it was built in; null when the root has no `stack-up`. Read in the
// root's worktree, which is on that branch until the milestone is merged or dropped: that branch may hold stack
// scripts the root's checkout does not. The stack gets a bare environment, not the server's: what it starts would
// carry the server's secrets, where a session that looks at a process finds them. A secret the system needs is the
// script's own to load.
const standOfEpic = (setup, epic, tag) =>
  Effect.map(scriptsOf(setup.places.root), (scripts) => {
    const command = (script) => scripts.find((s) => s.name === script)?.command ?? null;
    if (command("stack-up") === null) return null;
    const id = epic.replace(/^[^/]+\//, "");
    const env = {
      ...kept(STACK_ENV),
      EPIC_ID: id,
      EPIC_ROOT: setup.places.root,
      // Per stand of the milestone (`tag`): one built again on the same branch keeps what the stand before showed.
      EPIC_EVIDENCE: join(tmpdir(), `epic-${id}`, tag),
      ...Object.fromEntries(Object.keys(setup.repos).map((name) => [`EPIC_REPO_${name.toUpperCase().replace(/[^A-Z0-9]/g, "_")}`, setup.places[name]])),
    };
    return { cwd: setup.places.root, env, up: command("stack-up"), down: command("stack-down") };
  });
// Where all a stack script printed is kept, apart from the evidence, which goes to GitHub: `<script>.out` (its
// output: of `stack-up` the addresses and the logins) and `<script>.log` (what it wrote to stderr). A session and the
// owner get a script's status and these paths, and read the files when the status is not enough.
const printedIn = (stand) => join(tmpdir(), `stand-${stand.env.EPIC_ID}`, relative(join(tmpdir(), `epic-${stand.env.EPIC_ID}`), stand.env.EPIC_EVIDENCE));
export const printed = (stand, name) =>
  `All it printed is on this machine: \`${join(printedIn(stand), `${name}.out`)}\` (its output) and \`${join(printedIn(stand), `${name}.log`)}\` (its log).`;
// A stack script run on the stand: its exit code and the end of what it printed. Of `stack-up` only the end of the
// log: its output holds the logins, and stays in its file. Files that could not be written are said there, and fail
// nothing: the script has run, and its stand may be up.
const ran = (stand, name, command) =>
  Effect.flatMap(onStand(stand, command), (r) => {
    const log = r.out.slice(r.stdout.length);
    return Effect.map(
      Effect.promise(() =>
        mkdir(printedIn(stand), { recursive: true, mode: 0o700 })
          .then(() => writeFile(join(printedIn(stand), `${name}.out`), r.stdout, { mode: 0o600 }))
          .then(() => writeFile(join(printedIn(stand), `${name}.log`), log, { mode: 0o600 }))
          .then(() => "", (cause) => `\n\nWhat it printed could not be kept in ${printedIn(stand)}: ${cause.message}`),
      ),
      (lost) => ({ code: r.code, tail: (name === "stack-up" ? log : r.out).slice(-3000) + lost }),
    );
  });
// What `stack-up` printed, the addresses and the logins: for the owner's question in T3, which no one else reads.
export const doorsOf = (stand) => Effect.promise(() => readFile(join(printedIn(stand), "stack-up.out"), "utf8").catch(() => ""));
// What a session is told of a stand that is up, in place of what its start printed.
const doors = (stand) =>
  `The stand is up: \`${stand.up}\` exited 0. What it printed, the addresses and the logins, is the file ` +
  `\`${join(printedIn(stand), "stack-up.out")}\`: read it whole first. Its log, for when something does not answer: ` +
  `\`${join(printedIn(stand), "stack-up.log")}\`.`;
// A word of a `sh -c` line: a name the architect gave reaches the shell as one argument, whatever it holds.
export const quoted = (word) => `'${word.replaceAll("'", `'\\''`)}'`;
// The stand's own variables, as words of a shell line: for a loop that runs a stack script by hand.
const epicEnv = (stand) =>
  Object.entries(stand.env).filter(([name]) => name.startsWith("EPIC_")).map(([name, value]) => `${name}=${quoted(value)}`).join(" ");
// The root's script `name` run on the stand, with `args`; null when its t3.json has none. Read when it runs: the loop
// that writes the end-to-end tests may write the script that runs them.
const scriptOn = (stand, name, args = []) =>
  Effect.flatMap(scriptsOf(stand.cwd), (scripts) => {
    const command = scripts.find((s) => s.name === name)?.command;
    return command ? ran(stand, name, [command, ...args.map(quoted)].join(" ")) : Effect.succeed(null);
  });

// The stand of the build's result `stored`, kept for `onEnd`, which stops it when the run is cancelled; null when the
// root has no `stack-up`.
const standFor = (c, stored, tag) =>
  Effect.gen(function* () {
    const stand = yield* step(`stack-${tag}`, { returns: S.NullOr(Stand) }, standOfEpic(c.setup, stored.branch, tag));
    if (stand !== null) yield* step(`stand-${tag}`, { returns: S.Void }, Effect.asVoid(standOf(c.run.id).set(stand)));
    return stand;
  });
const upOf = (stand, tag) => step(`stand-up-${tag}`, { returns: Ran }, ran(stand, "stack-up", stand.up));
// That stand brought up: `{ stand, up }`, both null when the root has no `stack-up`.
export const standUp = (c, stored, tag) =>
  Effect.gen(function* () {
    const stand = yield* standFor(c, stored, tag);
    return { stand, up: stand && (yield* upOf(stand, tag)) };
  });
export const standDown = ({ stand, up }, tag) =>
  up && stand.down ? Effect.asVoid(step(`stand-down-${tag}`, { returns: Ran }, ran(stand, "stack-down", stand.down))) : Effect.void;

// A run of a loop of the root, in its worktree on the milestone's branch, reviewed from where that branch stands: the
// loop that writes the milestone's end-to-end tests (`e2e`), or the one that repairs the start of its stand (`stand`).
// `{ runId, passed, said }`, and the build's result with the root at the commit the loop left. Kept as the run a cancel
// of the program ends (`epicOf`).
const loopOf = (c, stored, name, input, about = "e2e") =>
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
      { runId: run.id, cwd: c.input.root, issue, thread: c.input.thread, where: `${about === "e2e" ? "The end-to-end tests" : "The start of the stand"} of milestone ${n} of the program ${id} ${about === "e2e" ? "are written" : "is repaired"} in ${root}, on ${stored.branch}.` },
      (runId) =>
        Effect.flatMap(step(`${name}/kept`, { returns: S.Void }, Effect.asVoid(epicOf(run.id).set(runId))), () => T3.title(`${m} · ${about} ${runId} · ${c.milestone.title}`)),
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
// there and the tests run again. While the stand shows the task not done, the milestone is built again from
// the branch its build ended on (`build`), REWORKS times at most; not when an epic left a `rest`: the
// milestone did not fit one epic, and the owner is asked at once. A stand
// that could not be checked builds nothing again: `blocked` says what stood in the way. `next` is where a check of the
// work goes on (`from`) once the owner repaired what failed it or stood in the way, with what they committed on its
// branch meanwhile, its count of builds again kept.
// `{ built, stored, shown, seen, heads, failed, blocked, next }`: the last build and its result, its stand as it was
// left (up for the owner; null when none came up), what every stand showed and each of its results in a line, and
// whether the last one showed the task not done.
export const checkOf = (c, built, stored, build, from = { k: 0, writer: null, reworks: 0 }) =>
  Effect.gen(function* () {
    const { input, id, n, m, milestone, ticket, prompts } = c;
    const write = milestone.e2e?.write.trim() ?? ""; // the end-to-end tests to write
    const names = milestone.e2e?.run ?? []; // those to run on the stand
    const seen = [];
    const heads = [];
    let writer = from.writer; // the loop that wrote the end-to-end tests
    let reworks = from.reworks; // the times the milestone was built again
    if (from.k > 0) {
      const now = yield* step(
        `heads-${n}-${from.k + 1}`,
        { returns: S.Record(S.String, S.String) },
        Effect.gen(function* () {
          const at = {};
          for (const r of stored.repos) at[r.repo] = yield* git(c.setup.places[r.repo], "rev-parse", stored.branch);
          return at;
        }),
      );
      stored = { ...stored, repos: stored.repos.map((r) => ({ ...r, head: now[r.repo] })) };
    }
    for (let k = from.k; ; k++) {
      const done = (shown, failed, blocked = null) => ({ built, stored, shown, seen: seen.join("\n\n"), heads, failed, blocked, next: { k: k + 1, writer, reworks } });
      if ((milestone.qa !== true && names.length === 0 && !write) || stored?.disposition !== "passed") return done(null, false);
      const tag = `${n}-${k + 1}`;
      const found = []; // what this stand showed, for the run that builds the milestone again
      // On the milestone's issue and in what the owner and the next architect read.
      const told = (what, verdict, text) =>
        Effect.gen(function* () {
          found.push(`### ${what} ${k + 1}: ${verdict}\n\n${text}`);
          seen.push(found.at(-1));
          heads.push(`${what} ${k + 1}: ${verdict}`);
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
      if (asked && asked.code !== 0) yield* told("Builds", "⚠️ not asked for ahead", `\`stack-build\` exited ${asked.code}, so the stand's start asks for them itself:\n\n${asked.tail}\n\n${printed(stand, "stack-build")}`);
      if (write && writer === null) {
        const wrote = yield* loopOf(c, stored, from.k > 0 ? `e2e-write-${tag}` : `e2e-write-${n}`, {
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
      const start = (up) => `\`${stand.up}\` exited ${up.code}` + (up.code === 0 ? "." : `:\n\n${up.tail}`);
      let up = yield* upOf(stand, tag);
      let text = start(up);
      // A start that failed is a defect of the root's code: a new loop repairs its cause, and the stand starts again.
      if (up.code !== 0 && up.code !== BLOCKED) {
        const head = stored.repos.find((r) => r.repo === "root")?.head;
        const fixed = yield* loopOf(
          c,
          stored,
          `stand-fix-${tag}`,
          {
            rounds: FIX_ROUNDS,
            task: fill(prompts["stand-red"], {
              up: stand.up,
              down: stand.down ?? "(none: t3.json has no stack-down)",
              code: up.code,
              env: epicEnv(stand),
              files: printed(stand, "stack-up"),
              out: up.tail,
            }),
          },
          "stand",
        );
        stored = fixed.stored;
        text += `\n\nThe loop that repairs the start, given that failure: ${fixed.said}`;
        const moved = stored.repos.find((r) => r.repo === "root")?.head !== head;
        if (fixed.passed && moved) {
          yield* standDown({ stand, up }, `${tag}-red`);
          up = yield* upOf(stand, `${tag}-again`);
          text += `\n\nStarted again from its commit: ${start(up)}`;
        } else if (fixed.passed) {
          // A loop that passed changing nothing found no cause in the code: no build repairs what is not there.
          yield* told("Stand", "⛔ it could not start", `${text}\n\n${printed(stand, "stack-up")}`);
          return done({ stand, up }, false, "its stand did not start, and the loop that repairs it found no cause in the code");
        }
      }
      const shown = { stand, up };
      if (up.code === BLOCKED) {
        yield* told("Stand", "⛔ it could not start", `${text}\n\nExit ${BLOCKED} is for what no code of the repositories gives.\n\n${printed(stand, "stack-up")}`);
        return done(shown, false, "its stand could not start");
      }
      let failed = up.code !== 0;
      yield* told("Stand", failed ? "❌ it did not start" : "✅ it is up", `${text}\n\n${printed(stand, "stack-up")}`);
      if (!failed && names.length > 0) {
        let tests = yield* step(`e2e-${tag}`, { returns: S.NullOr(Ran) }, scriptOn(stand, "stack-e2e", names));
        if (tests === null) {
          yield* told("E2E", "❌ nothing runs them", "The root's t3.json has no script named stack-e2e: the end-to-end tests the owner asked for did not run.");
          return done(shown, true);
        }
        let fix = "";
        if (tests.code !== 0 && tests.code !== BLOCKED && writer !== null) {
          const head = stored.repos.find((r) => r.repo === "root")?.head;
          const fixed = yield* loopOf(c, stored, `e2e-fix-${tag}`, {
            continue: writer,
            rounds: FIX_ROUNDS,
            task: fill(prompts["e2e-red"], {
              run: names.map(quoted).join(" "),
              env: epicEnv(stand),
              stack: doors(stand),
              out: tests.tail,
            }),
          });
          stored = fixed.stored;
          fix = `\n\nThe loop that wrote the tests, given the failure: ${fixed.said}`;
          // Only a test that changed runs again: the system on the stand is the one that failed it.
          if (stored.repos.find((r) => r.repo === "root")?.head !== head) tests = yield* step(`e2e-${tag}-again`, { returns: Ran }, scriptOn(stand, "stack-e2e", names));
        }
        if (tests.code === BLOCKED) {
          yield* told("E2E", "⛔ the end-to-end tests could not run", `\`stack-e2e\` exited ${BLOCKED}, for what no code of the repositories gives:\n\n${tests.tail}\n\n${printed(stand, "stack-e2e")}${fix}`);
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
        const folder = stand.env.EPIC_EVIDENCE;
        const checked = yield* agent.try(`qa-${tag}`, {
          project: input.root,
          workspace: { type: "existing_worktree", worktreePath: stand.cwd, branch: stored.branch },
          model: input.qa ?? QA,
          title: `${c.headline} · QA ${tag}`,
          timeout: SESSION_TIMEOUT,
          quiet: QUIET,
          returns: Checked,
          brief: fill(prompts.qa, { task: milestone.task, summary: stored.summary ?? "(none)", stack: doors(stand), evidence: folder, quiet: QUIET }) + qaMore,
        });
        // A QA that gave no result looked at nothing: the stand was not checked.
        const verdict = checked.outcome === "done" ? checked.value.verdict : "blocked";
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
        if (verdict === "blocked") return done(shown, false, checked.outcome === "done" ? "QA could not look at its stand" : "QA gave no result");
      }
      // An epic that built only part of the milestone is not built again: its stand judged the whole task.
      if (!failed || reworks === REWORKS || stored.rest) return done(shown, failed);
      reworks++;
      // Built again: the stand goes, and so do the issues an epic made, whose work the next build carries on.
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
