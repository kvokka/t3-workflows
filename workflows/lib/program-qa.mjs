// A milestone's stand and its QA (program.mjs): the stand brought up once from the program's worktrees, on the
// milestone's branch, by the root's `stack-up`; a session that takes pictures on it of what the milestone built, for
// the owner; and the stand left up while the owner decides.
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Ran } from "./program-keys.mjs";
import { Stand, fill, onStand, scriptsOf, standOf } from "./shell.mjs";

const { step, agent } = T3;
const S = Schema;

const QA = { instanceId: "claude-coder", model: "claude-sonnet-5-5", options: [{ id: "effort", value: "high" }] };
const SESSION_TIMEOUT = "1 hour";
const QUIET = "10 minutes";
// What the stack scripts keep of the server's environment.
const STACK_ENV = ["PATH", "HOME", "USER", "LOGNAME", "SHELL", "LANG", "LC_ALL", "TZ", "TMPDIR", "DOCKER_HOST", "XDG_RUNTIME_DIR"];
export const Shots = S.Struct({ shots: S.Array(S.Struct({ file: S.String, shows: S.String })), report: S.String });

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
      ...Object.fromEntries(STACK_ENV.filter((name) => name in process.env).map((name) => [name, process.env[name]])),
      EPIC_ID: id,
      EPIC_ROOT: setup.places.root,
      EPIC_EVIDENCE: join(tmpdir(), `epic-${id}`),
      ...Object.fromEntries(Object.keys(setup.repos).map((name) => [`EPIC_REPO_${name.toUpperCase().replace(/[^A-Z0-9]/g, "_")}`, setup.places[name]])),
    };
    return { cwd: setup.places.root, env, up: command("stack-up"), down: command("stack-down") };
  });

// `{ stand, up, seen }` from the run's context `c`: the stand (null when the root has no `stack-up`, or neither QA nor
// the owner looks at it), what its start returned (null when not started), and what QA saw ("" when no QA was due). `look`: the owner
// is to decide on the milestone on this stand.
export const showOf = (c, look) =>
  Effect.gen(function* () {
    const { input, run, n, headline, setup, milestone, stored, prompts } = c;
    const qa = milestone.qa !== false;
    if (!qa && !look) return { stand: null, up: null, seen: "" };
    const stand = yield* step(`stack-${n}`, { returns: S.NullOr(Stand) }, standOfEpic(setup, stored.branch));
    if (stand === null) return { stand: null, up: null, seen: "" };
    // Kept for `onEnd`: a run cancelled while the stand is up stops it.
    yield* step(`stand-${n}`, { returns: S.Void }, Effect.asVoid(standOf(run.id).set(stand)));
    const up = yield* step(`stand-up-${n}`, { returns: Ran }, Effect.map(onStand(stand, stand.up), (r) => ({ code: r.code, tail: r.out.slice(-3000) })));
    if (!qa) return { stand, up, seen: "" };
    // A stand that does not start is what QA saw: the architect of the next milestone plans its repair.
    if (up.code !== 0) return { stand, up, seen: `The stand did not start (\`${stand.up}\` exited ${up.code}):\n\n${up.tail}` };
    const evidence = stand.env.EPIC_EVIDENCE;
    const shot = yield* agent.try(`qa-${n}`, {
      project: input.root,
      workspace: { type: "existing_worktree", worktreePath: stand.cwd, branch: stored.branch },
      model: input.qa ?? QA,
      title: `${headline} · QA ${n}`,
      timeout: SESSION_TIMEOUT,
      quiet: QUIET,
      returns: Shots,
      brief: fill(prompts.qa, { task: milestone.task, summary: stored.summary ?? "(none)", stack: up.tail, evidence, quiet: QUIET }) + qaTime,
    });
    const seen =
      shot.outcome === "done"
        ? `${shot.value.report}\n\nThe pictures, in ${evidence}:\n${shot.value.shots.map((s) => `- \`${s.file}\`: ${s.shows}`).join("\n")}`
        : `QA gave no report: ${shot.reason}`;
    return { stand, up, seen };
  });
