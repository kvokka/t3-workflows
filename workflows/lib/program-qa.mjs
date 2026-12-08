// A milestone's stand and its QA (program.mjs): the stand brought up once from the epic's worktrees, a session that
// takes pictures of what the milestone built on it for the owner, and the stand left up while the owner decides.
import { Ran } from "./program-keys.mjs";
import { fill, onStand, standOf } from "./shell.mjs";

const { step, agent } = T3;
const S = Schema;

const QA = { instanceId: "claude-coder", model: "claude-sonnet-5-5", options: [{ id: "effort", value: "high" }] };
const SESSION_TIMEOUT = "1 hour";
const QUIET = "10 minutes";
export const Shots = S.Struct({ shots: S.Array(S.Struct({ file: S.String, shows: S.String })), report: S.String });

// QA's limit of time, after its prompt and not in it: a run on an older version of this file reads the newer prompt,
// and a value the prompt named that this file did not give would fail it.
const qaTime =
  `\n\n## Your time\n\nThis session ends ${SESSION_TIMEOUT} after its start, whatever it has done: a result not ` +
  "submitted by then is lost, and the run goes on without it.";

// `{ stand, up, seen }` from the run's context `c`: the stand (null when the epic left none, or neither QA nor the owner
// looks at it), what its start returned (null when not started), and what QA saw ("" when no QA was due). `look`: the owner
// is to decide on the milestone on this stand.
export const showOf = (c, look) =>
  Effect.gen(function* () {
    const { input, run, n, headline, milestone, stored, prompts } = c;
    const stand = stored?.stand ?? null;
    const qa = milestone.qa !== false;
    if (stand === null || (!qa && !look)) return { stand: null, up: null, seen: "" };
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
