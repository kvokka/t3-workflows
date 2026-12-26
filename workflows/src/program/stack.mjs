// The stack scripts of a milestone, as its stand runs them. This covers the stand made from the worktrees the milestone
// was built in, brought up by the project's `stack-up`, and its other scripts run on it. It also covers all they print,
// kept on this machine, and the stand's stop, the same for a run that goes on, one that is cancelled and one that
// cannot go on. What is looked at on the stand, and what follows, is stand.mjs.
import { mkdir } from "node:fs/promises";
import { basename, join } from "node:path";
import { quoted, runScript } from "../engine/exec.mjs";
import { runFiles } from "../engine/files.mjs";
import { publicStep } from "../engine/links.mjs";
import { live } from "../engine/live.mjs";
import { READ_RETRY, step } from "../engine/step.mjs";
import { withSnapshot } from "../git/tree.mjs";
import { comment } from "../github/comments.mjs";
import { marker } from "../github/gh.mjs";
import { PLATFORM, repoVariable } from "../project/platform.mjs";
import { asLeft, onBranch, stillHere, unlessMoved, whileThere } from "../runs/ownership.mjs";
import { scriptsOf } from "../runs/worktrees.mjs";
import { Ran } from "./keys.mjs";

const S = Schema;
// The stand while it may be up: a run that ends cancelled stops it in its `onEnd`, where the body's values are gone.
const Stand = S.Struct({ head: S.String, cwd: S.String, env: S.Record(S.String, S.String), up: S.String, down: S.String });
const Check = S.Struct({ input: S.String, result: S.optional(S.NullOr(Ran)) });
const Active = S.Struct({ ...Stand.fields, checks: S.optional(S.Record(S.String, Check)) });
export const standOf = (id) => T3.store.entry(`stands/${id}`, Active);

// What the stack scripts keep of the server's environment.
const STACK_ENV = ["PATH", "HOME", "USER", "LOGNAME", "SHELL", "LANG", "LC_ALL", "TZ", "TMPDIR", "DOCKER_HOST", "XDG_RUNTIME_DIR"];
// What `stack-build` keeps besides: the GitHub token its push asks for the builds with. It pushes and ends, so nothing
// that lives on the stand carries the token.
const BUILD_ENV = ["GITHUB_TOKEN", "GH_TOKEN"];
const kept = (names) => Object.fromEntries(names.filter((name) => name in process.env).map((name) => [name, process.env[name]]));

// The stand of a milestone, named after the branch it was built on (`epic/<id>`, `milestone/<id>-m<n>`), from the
// worktrees it was built in; null when the project has no `stack-up`. The commands are those of the platform's commit
// `head`, which may hold stack scripts the checkout of the owner does not. The step keeps them for each later one and for the stop.
// The stack gets a bare environment, not the server's: what it starts would carry the server's secrets, where a session that looks
// at a process finds them. A secret the system needs is the script's own to load.
const standOfBuild = ({ setup, run }, built, tag, head) =>
  Effect.gen(function* () {
    const scripts = yield* scriptsOf(setup.places[PLATFORM], head);
    const command = (script) => scripts.find((s) => s.name === script)?.command ?? null;
    if (command("stack-up") === null) return null;
    const id = built.replace(/^[^/]+\//, "");
    const env = {
      ...kept(STACK_ENV),
      STAND_ID: id,
      STAND_STATE: join(runFiles(run.id), "state", id, tag),
      // Per stand of the milestone (`tag`): one built again on the same branch keeps what the stand before showed.
      STAND_EVIDENCE: join(runFiles(run.id), `evidence-${id}`, tag),
      ...Object.fromEntries(Object.entries(setup.places).map(([name, path]) => [repoVariable(name), path])),
    };
    return { head, cwd: setup.places[PLATFORM], env, up: command("stack-up"), down: command("stack-down"), build: command("stack-build") };
  });
// Where all a stack script printed is kept, apart from the evidence, which goes to GitHub. That is `<script>.out` (its
// output: of `stack-up` the addresses and the logins) and `<script>.log` (what it wrote to stderr). A session and the
// owner get a script's status and these paths, and read the files when the status is not enough.
const printedIn = (stand) => join(stand.env.STAND_EVIDENCE, "../..", `stand-${stand.env.STAND_ID}`, basename(stand.env.STAND_EVIDENCE));
export const printed = (stand, name) =>
  `All it printed is on this machine: \`${join(printedIn(stand), `${name}.out`)}\` (its output) and \`${join(printedIn(stand), `${name}.log`)}\` (its log).`;
// A retry of a failed stop appends to its files. Only its new output goes into this step.
// The stdout of stack-up holds logins and stays out of both the result and the live output.
// `seen`: the id of the run with each repository as it has just seen it (`standTrees`), which has to stand so still once the
// script has its turn. A stop needs none.
const ran = (stand, name, command, prints, seen) =>
  Effect.gen(function* () {
    const folder = printedIn(stand);
    const { code, timedOut, out, unsaved, warning } = yield* runScript(command, stand.cwd, {
      env: stand.env, lock: stand.lock,
      check: seen && (async () => { for (const { place, tree } of seen.trees) await stillHere(place, tree, seen.run)(); }),
      secrets: BUILD_ENV,
      prints: prints && ((...files) => files.forEach(prints)),
      keep: { folder, name, append: name === "stack-down", private: name === "stack-up" },
    });
    const tail = out.slice(-3000);
    return {
      said: `exited ${code}: ${tail.trim().split("\n").at(-1)}`, code, timedOut, tail,
      ...(name === "stack-up" && unsaved && { addresses: unsaved }),
      ...(name === "stack-down" && warning && { warning }),
    };
  });
export const addresses = (stand) => stand.addresses ?? join(printedIn(stand), "stack-up.out");
// The start of a shell line that runs a command as the stand does: in its environment and no other. So a start that
// fails for a variable it lacks fails in a session's shell too.
export const bare = (stand) => `env -i ${Object.entries(stand.env).map(([name, value]) => `${name}=${quoted(value)}`).join(" ")} sh -c`;
// The project's script `name` run on the stand, with `args`; null when its t3.json has none. Read when it runs, at the
// commit that the platform has by then: the loop that writes the end-to-end tests may write the script that runs them.
// `seen`: as `ran` takes it.
export const scriptOn = (stand, name, args = [], prints, output = name, seen) =>
  Effect.flatMap(Effect.mapError(scriptsOf(stand.cwd, seen ? headsOf(seen.trees)[PLATFORM] : stand.head), (cause) => Object.assign(cause, { unstarted: true })), (scripts) => {
    const command = scripts.find((s) => s.name === name)?.command;
    return command ? ran(stand, output, [command, ...args.map(quoted)].join(" "), prints, seen) : Effect.succeed(null);
  });

// A test can change the stand before T3 journals the step. Claim the attempt before spawning
// its shell and keep its verified outcome with the stand until teardown. Tests that never began give the claim back.
// `verify`: the look at the worktrees (`standThere`).
export const runE2E = (runId, stand, name, names, output, verify) =>
  live(name, { returns: S.NullOr(Ran) }, (prints) => Effect.gen(function* () {
    const trees = yield* verify;
    const input = JSON.stringify([Object.entries(headsOf(trees)).sort(), names]);
    const entry = standOf(`${runId}/${stand.env.STAND_ID}`);
    const unknown = `Unknown outcome of ${name}. Cancel ${runId} and replan the milestone on a fresh stand.`;
    const record = (result) => T3.store.transaction(Effect.gen(function* () {
      const current = Option.getOrNull(yield* entry.get);
      const prior = current?.checks?.[name];
      if (current?.env.STAND_STATE !== stand.env.STAND_STATE || (prior && prior.input !== input) ||
          (result !== undefined && !prior))
        return yield* Effect.fail(new Error(`Cannot verify the stand, revisions or selection for ${name}. Cancel ${runId} and replan the milestone.`));
      if (prior && result === undefined) {
        if (prior.result === undefined)
          return yield* Effect.fail(new Error(unknown));
        return prior;
      }
      const check = result === undefined ? { input } : { input, result };
      yield* entry.set({ ...current, checks: { ...current.checks, [name]: check } });
    }));
    const saved = yield* record();
    if (saved) return saved.result;
    const forget = entry.update((held) => {
      const current = Option.getOrNull(held);
      return current ? { ...current, checks: Object.fromEntries(Object.entries(current.checks ?? {}).filter(([check]) => check !== name)) } : undefined;
    });
    const result = yield* unlessMoved(verify, Effect.catch(scriptOn(stand, "stack-e2e", names, prints, output, { run: runId, trees }), (cause) =>
      cause.unstarted ? Effect.andThen(forget, Effect.fail(cause)) : Effect.fail(cause)));
    // Without a script nothing has touched the stand, and a later attempt may look for one again.
    if (result === null) return yield* Effect.andThen(forget, Effect.as(verify, null));
    // Whatever they changed, no later attempt can tell what the tests said.
    yield* Effect.mapError(verify, (cause) => new Error(`${(cause.cause ?? cause).message}. ${unknown}`, { cause }));
    yield* record(result);
    return result;
  }));

// A stand uses the worktrees, so they must still hold the commits its build returned. Gives each repository with its
// worktree and its `tree`.
const standTrees = (places, stored, creator, base) =>
  Effect.gen(function* () {
    const trees = [];
    for (const { repo, path, head } of stored.repos) {
      const place = { worktree: places[repo], creator };
      trees.push({ repo, place, tree: yield* onBranch({ ...place, project: path, branch: stored.branch, clean: true, base }, base ? undefined : head) });
    }
    return trees;
  });
const headsOf = (trees) => Object.fromEntries(trees.map(({ repo, tree }) => [repo, tree.head]));
export const standHeads = (...args) => Effect.map(standTrees(...args), headsOf);
// The same for a step of the run `c`, which waits for whoever changed one of them.
export const standThere = (c, stored) => asLeft(c.run.id, standTrees(c.setup.places, stored, c.branch));

// A prerequisite outside the repositories. A timeout gives no such diagnosis.
export const prerequisite = (script, result, output = script) =>
  result?.code === 75 && !result.timedOut ? { script, output, tail: result.tail } : null;

const prepareState = (stand) => Effect.promise(() => mkdir(stand.env.STAND_STATE, { recursive: true, mode: 0o700 }));
const Stack = S.Struct({ ...Stand.fields, build: S.NullOr(S.String) });
// QA and owner previews order images for the current commits. Only exit 75 blocks startup.
export const prepareStand = (c, stored, tag, order = true) =>
  Effect.gen(function* () {
    const verify = standThere(c, stored);
    const stack = yield* step(`stack-${tag}`, { returns: S.NullOr(Stack), retry: READ_RETRY },
      Effect.flatMap(verify, (trees) => whileThere(verify, standOfBuild(c, stored.branch, tag, headsOf(trees)[PLATFORM]))));
    if (!stack) return { stand: null };
    const { build: command, ...stand } = stack;
    if (!order || !command) return { stand };
    const build = yield* step(`stand-build-${tag}`, { returns: Ran }, Effect.gen(function* () {
      const trees = yield* verify;
      yield* prepareState(stand);
      return yield* ran({ ...stand, env: { ...stand.env, ...kept(BUILD_ENV) } }, "stack-build", command, undefined, { run: c.run.id, trees });
    }));
    return { stand, build, blocker: prerequisite("stack-build", build) };
  });
// That stand brought up. It is kept for its stop before it starts: a run cancelled midway leaves half a stand. Each
// stand of a run has its own record, for one that did not stop not to be forgotten with the next.
export const upOf = (c, stand, tag, verify) =>
  live(`stand-up-${tag}`, { returns: Ran }, (prints) =>
    Effect.gen(function* () {
      const trees = yield* verify;
      yield* prepareState(stand);
      yield* Effect.promise(() => mkdir(stand.env.STAND_EVIDENCE, { recursive: true, mode: 0o700 }));
      yield* standOf(`${c.run.id}/${stand.env.STAND_ID}`).set(stand);
      return yield* ran(stand, "stack-up", stand.up, prints, { run: c.run.id, trees });
    }));
// `{ stand, up }` of a stand brought up, both null when the project has no `stack-up`.
export const standUp = (c, stored, tag) =>
  Effect.gen(function* () {
    const { stand, build, blocker } = yield* prepareStand(c, stored, tag);
    if (blocker) return { stand, up: null, blocker };
    if (build?.code) {
      c.heads.push(`Preview build exited ${build.code}`);
      c.shows.push(`${c.heads.at(-1)}. ${build.tail}\n\n${printed(stand, "stack-build")}`);
    }
    const up = stand && (yield* upOf(c, stand, tag, standThere(c, stored)));
    return { stand, up, blocker: prerequisite("stack-up", up) };
  });

// The stands the run `runId` brought up and has not stopped, stopped: `stopped`, whether all of them are, and what is
// said of it; null when it has none. The record of a stand goes only once its `stack-down` exited 0.
const Down = S.Struct({ stopped: S.Boolean, said: S.String });
const tryDown = (runId, prints) =>
  Effect.gen(function* () {
    const stands = yield* T3.store.entries(`stands/${runId}/`, Active);
    if (stands.length === 0) return null;
    const left = [];
    const warnings = [];
    for (const { key, value: stand } of stands) {
      const named = `the stand \`${stand.env.STAND_ID}\``;
      // A snapshot that cannot be made leaves this stand up, and the other stands and the caller's notices their turn.
      const down = yield* Effect.catch(withSnapshot(stand.cwd, stand.head, (cwd) => {
        const env = { ...stand.env, [repoVariable(PLATFORM)]: cwd };
        return ran({ ...stand, lock: stand.cwd, cwd, env }, "stack-down", stand.down, prints);
      }), (cause) => Effect.succeed({ unrun: cause.message }));
      if (down.warning) warnings.push(down.warning);
      if (down.code === 0) yield* T3.store.entry(key, Stand).delete;
      else left.push(`${named} did not stop: ` + (down.unrun ? `\`${stand.down}\` could not run: ${down.unrun}`
        : `\`${stand.down}\` exited ${down.code}: ${down.tail.slice(-500).trim()}\n\n${printed(stand, "stack-down")}`));
    }
    return { stopped: left.length === 0, said: [...left, ...warnings].join("\n\n") || "its stand is stopped" };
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
    yield* step.try(`gh-down-${tag}`, { returns: S.String }, comment(c.run.id, c.input.project, c.ticket, marker("program", c.id, c.m, `down-${tag}`), `## ${head}\n\n${publicStep(c.run.id, name, "Stand cleanup failed")}`));
    yield* live(`${name}/retry`, { returns: S.NullOr(S.String) }, (prints) => stopStands(c.run.id, prints));
    c.heads.push(`${head}. Cleanup succeeded on retry.`);
    c.shows.push(`### ${c.heads.at(-1)}\n\n${down.said}`);
  });
