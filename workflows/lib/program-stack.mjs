// The stack scripts of a program's milestone (program.mjs), as its stand runs them: the stand made from the worktrees
// the milestone was built in, brought up by the root's `stack-up`, its other scripts run on it, all they print kept on
// this machine, and its stop, the same for a run that goes on, one that is cancelled and one that cannot go on.
// What is looked at on the stand, and what follows, is lib/program-stand.mjs.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { runFiles } from "./run-files.mjs";
import { comment, marker } from "./github.mjs";
import { live } from "./live.mjs";
import { Ran } from "./program-keys.mjs";
import { repoVariable } from "./project.mjs";
import { Stand, git, onStand, publicStep, scriptsOf, standOf, tree, withSnapshot } from "./shell.mjs";
import { READ_RETRY, step } from "./step.mjs";

const S = Schema;

// What the stack scripts keep of the server's environment.
const STACK_ENV = ["PATH", "HOME", "USER", "LOGNAME", "SHELL", "LANG", "LC_ALL", "TZ", "TMPDIR", "DOCKER_HOST", "XDG_RUNTIME_DIR"];
// What `stack-build` keeps besides: the GitHub token its push asks for the builds with. It pushes and ends, so nothing
// that lives on the stand carries the token.
const BUILD_ENV = ["GITHUB_TOKEN", "GH_TOKEN"];
const kept = (names) => Object.fromEntries(names.filter((name) => name in process.env).map((name) => [name, process.env[name]]));

// The stand of a milestone, named after the branch it was built on (`epic/<id>`, `milestone/<id>-m<n>`), from the
// worktrees it was built in; null when the root has no `stack-up`. Read in the
// root's worktree, which is on that branch until the milestone is merged or dropped: that branch may hold stack
// scripts the root's checkout does not. The stack gets a bare environment, not the server's: what it starts would
// carry the server's secrets, where a session that looks at a process finds them. A secret the system needs is the
// script's own to load.
const standOfEpic = ({ setup, run }, epic, tag) =>
  Effect.gen(function* () {
    const scripts = yield* scriptsOf(setup.places.root);
    const command = (script) => scripts.find((s) => s.name === script)?.command ?? null;
    if (command("stack-up") === null) return null;
    const id = epic.replace(/^[^/]+\//, "");
    const env = {
      ...kept(STACK_ENV),
      EPIC_ID: id,
      EPIC_ROOT: setup.places.root,
      EPIC_STATE: join(runFiles(run.id), "state", id, tag),
      // Per stand of the milestone (`tag`): one built again on the same branch keeps what the stand before showed.
      EPIC_EVIDENCE: join(runFiles(run.id), `epic-${id}`, tag),
      ...Object.fromEntries(Object.entries(setup.places).map(([name, path]) => [repoVariable(name), path])),
    };
    const head = yield* git(setup.places.root, "rev-parse", "HEAD");
    return { head, cwd: setup.places.root, env, up: command("stack-up"), down: command("stack-down") };
  });
// Where all a stack script printed is kept, apart from the evidence, which goes to GitHub: `<script>.out` (its
// output: of `stack-up` the addresses and the logins) and `<script>.log` (what it wrote to stderr). A session and the
// owner get a script's status and these paths, and read the files when the status is not enough.
const printedIn = (stand) => join(stand.env.EPIC_EVIDENCE, "../..", `stand-${stand.env.EPIC_ID}`, basename(stand.env.EPIC_EVIDENCE));
export const printed = (stand, name) =>
  `All it printed is on this machine: \`${join(printedIn(stand), `${name}.out`)}\` (its output) and \`${join(printedIn(stand), `${name}.log`)}\` (its log).`;
// A stack script run on the stand: its exit code and the end of what it printed. Of `stack-up` only the end of the
// log: its output holds the logins, and stays in its file. Files that could not be written are said there, and fail
// nothing: the script has run, and its stand may be up.
// `prints` (lib/live.mjs) gets the same: of `stack-up` the log alone.
const ran = (stand, name, command, prints) =>
  Effect.flatMap(onStand(stand, command, prints && ((out, log) => (name === "stack-up" ? [log] : [out, log]).forEach(prints))), (r) => {
    const log = r.out.slice(r.stdout.length);
    const shown = name === "stack-up" ? log : r.out;
    // A successful retry must leave the diagnostics of the failed stop intact.
    const options = { mode: 0o600, flag: name === "stack-down" ? "a" : "w" };
    return Effect.map(
      Effect.promise(() =>
        mkdir(printedIn(stand), { recursive: true, mode: 0o700 })
          .then(() => writeFile(join(printedIn(stand), `${name}.out`), r.stdout, options))
          .then(() => writeFile(join(printedIn(stand), `${name}.log`), log, options))
          .then(() => "", (cause) => `\n\nWhat it printed could not be kept in ${printedIn(stand)}: ${cause.message}`),
      ),
      (lost) => ({ said: `exited ${r.code}: ${shown.trim().split("\n").at(-1)}`, code: r.code, timedOut: r.timedOut, tail: shown.slice(-3000) + lost }),
    );
  });
// What `stack-up` printed, the addresses and the logins: for the owner's question in T3, which no one else reads.
export const doorsOf = (stand) => Effect.promise(() => readFile(join(printedIn(stand), "stack-up.out"), "utf8").catch(() => ""));
// What a session is told of a stand that is up, in place of what its start printed.
export const doors = (stand) =>
  `The stand is up: \`${stand.up}\` exited 0. What it printed, the addresses and the logins, is the file ` +
  `\`${join(printedIn(stand), "stack-up.out")}\`: read it whole first. Its log, for when something does not answer: ` +
  `\`${join(printedIn(stand), "stack-up.log")}\`.`;
// A word of a `sh -c` line: a name the architect gave reaches the shell as one argument, whatever it holds.
export const quoted = (word) => `'${word.replaceAll("'", `'\\''`)}'`;
// The start of a shell line that runs a command as the stand does: in its environment and no other, so that a start
// that fails for a variable it lacks fails in a session's shell too.
export const bare = (stand) => `env -i ${Object.entries(stand.env).map(([name, value]) => `${name}=${quoted(value)}`).join(" ")} sh -c`;
// The root's script `name` run on the stand, with `args`; null when its t3.json has none. Read when it runs: the loop
// that writes the end-to-end tests may write the script that runs them.
export const scriptOn = (stand, name, args = [], prints, output = name) =>
  Effect.flatMap(scriptsOf(stand.cwd), (scripts) => {
    const command = scripts.find((s) => s.name === name)?.command;
    return command ? ran(stand, output, [command, ...args.map(quoted)].join(" "), prints) : Effect.succeed(null);
  });
// The builds of the stand asked for, ahead of its start; null when the root has no `stack-build`.
export const buildsOf = (stand, tag, verify) =>
  step(`stand-build-${tag}`, { returns: S.NullOr(Ran) }, Effect.gen(function* () {
    yield* verify;
    yield* Effect.promise(() => mkdir(stand.env.EPIC_STATE, { recursive: true, mode: 0o700 }));
    return yield* scriptOn({ ...stand, env: { ...stand.env, ...kept(BUILD_ENV) } }, "stack-build");
  }));

// A stand uses the worktrees, so they must still hold the commits its build returned.
export const standHeads = (places, stored, rechecking) =>
  Effect.gen(function* () {
    const at = {};
    for (const { repo, head } of stored.repos) {
      const path = places[repo];
      const current = yield* tree(path);
      const { branch } = current;
      if (branch !== stored.branch || current.dirty || (!rechecking && current.head !== head))
        return yield* Effect.fail(new Error(`Expected a clean ${stored.branch} in ${path}${rechecking ? "" : ` at ${head}`}, found ${branch || "detached HEAD"} at ${current.head} with ${current.dirty} uncommitted paths.`));
      at[repo] = current.head;
    }
    return at;
  });

// A prerequisite outside the repositories. A timeout gives no such diagnosis.
export const prerequisite = (script, result, output = script) =>
  result?.code === 75 && !result.timedOut ? { script, output, tail: result.tail } : null;

// The stand of the build's result `stored`; null when the root has no `stack-up`.
export const standFor = (c, stored, tag, verify) =>
  step(`stack-${tag}`, { returns: S.NullOr(Stand), retry: READ_RETRY }, Effect.andThen(verify, standOfEpic(c, stored.branch, tag)));
// That stand brought up. It is kept for its stop before it starts: a run cancelled midway leaves half a stand. Each
// stand of a run has its own record, for one that did not stop not to be forgotten with the next.
export const upOf = (c, stand, tag, verify) =>
  live(`stand-up-${tag}`, { returns: Ran }, (prints) =>
    Effect.gen(function* () {
      yield* verify;
      yield* Effect.promise(() => mkdir(stand.env.EPIC_EVIDENCE, { recursive: true, mode: 0o700 }));
      yield* standOf(`${c.run.id}/${stand.env.EPIC_ID}`).set(stand);
      return yield* ran(stand, "stack-up", stand.up, prints);
    }));
// `{ stand, up }` of a stand brought up, both null when the root has no `stack-up`.
export const standUp = (c, stored, tag) =>
  Effect.gen(function* () {
    const verify = standHeads(c.setup.places, stored, false);
    const stand = yield* standFor(c, stored, tag, verify);
    const build = stand && (yield* buildsOf(stand, tag, verify));
    const blocker = prerequisite("stack-build", build);
    if (blocker) return { stand, up: null, blocker };
    if (build?.code) {
      c.heads.push(`Preview build exited ${build.code}`);
      c.shows.push(`${c.heads.at(-1)}. ${build.tail}\n\n${printed(stand, "stack-build")}`);
    }
    const up = stand && (yield* upOf(c, stand, tag, verify));
    return { stand, up, blocker: prerequisite("stack-up", up) };
  });

// The stands the run `runId` brought up and has not stopped, stopped: `stopped`, whether all of them are, and what is
// said of it; null when it has none. The record of a stand goes only once its `stack-down` exited 0.
const Down = S.Struct({ stopped: S.Boolean, said: S.String });
const tryDown = (runId, prints) =>
  Effect.gen(function* () {
    const stands = yield* T3.store.entries(`stands/${runId}/`, Stand);
    if (stands.length === 0) return null;
    const left = [];
    for (const { key, value: stand } of stands) {
      const named = `the stand \`${stand.env.EPIC_ID}\``;
      const down = yield* withSnapshot(stand.cwd, stand.head, (cwd) => {
        const env = { ...stand.env, EPIC_ROOT: cwd, EPIC_REPO_ROOT: cwd };
        return ran({ ...stand, lock: stand.cwd, cwd, env }, "stack-down", stand.down, prints);
      });
      if (down.code === 0) yield* T3.store.entry(key, Stand).delete;
      else left.push(`${named} did not stop: \`${stand.down}\` exited ${down.code}: ${down.tail.slice(-500).trim()}\n\n${printed(stand, "stack-down")}`);
    }
    return { stopped: left.length === 0, said: left.join("\n\n") || "its stand is stopped" };
  });
// A cancelled run cannot resume a failed step. Retry the saved commands here and leave
// any remaining stands to block both a new program run and a direct claim on its checkout.
export const stopOnCancel = (runId) =>
  Effect.gen(function* () {
    const down = yield* tryDown(runId);
    if (!down || down.stopped) return down;
    const retry = yield* tryDown(runId);
    if (!retry || retry.stopped) return retry;
    return { stopped: false, said: `${retry.said}\n\nThe worktrees remain reserved. A new run retries cleanup before taking them over.` };
  });

// A handoff, including recovery from cancellation, requires proof of cleanup.
export const stopStands = (runId, prints) =>
  Effect.flatMap(tryDown(runId, prints), (down) =>
    down && !down.stopped ? Effect.fail(new Error(down.said)) : Effect.succeed(down?.said ?? null));

// Keep the failed attempt in the journal and on the issue. Only the idempotent stop runs again.
// If it still fails, a resume retries this step with the saved command, before any branch switch.
export const standDown = (c, tag) =>
  Effect.gen(function* () {
    const name = `stand-down-${tag}`;
    const down = yield* live(name, { returns: S.NullOr(Down) }, (prints) => tryDown(c.run.id, prints));
    if (down === null || down.stopped) return;
    const head = `⚠️ The first stop of stand ${tag} failed`;
    if (c.ticket)
      yield* step.try(`gh-down-${tag}`, { returns: S.String }, comment(c.input.root, c.ticket, marker("program", c.id, c.m, `down-${tag}`), `## ${head}\n\n${publicStep(c.run.id, name, "Stand cleanup failed")}`));
    yield* live(`${name}/retry`, { returns: S.NullOr(S.String) }, (prints) => stopStands(c.run.id, prints));
    c.heads.push(`${head}. Cleanup succeeded on retry.`);
    c.shows.push(`### ${c.heads.at(-1)}\n\n${down.said}`);
  });
