// Each repository gets one scout. A later draft can expand the selection without repeating earlier sessions.
import { FAN_OUT } from "../engine/slots.mjs";
import { READ_RETRY, step, tryPromise } from "../engine/step.mjs";
import { fill } from "../engine/text.mjs";
import { PLATFORM } from "../project/platform.mjs";
import { checkPresets, checkPresetsAt, sessionsIn } from "../project/principles.mjs";
import { asLeft, onBranch, whileThere } from "../runs/ownership.mjs";
import { EPIC } from "../runs/runs.mjs";
import { QUIET, SCOUT_TIMEOUT } from "../sessions/limits.mjs";
import { oneShot } from "../sessions/persist.mjs";
import { presetOf } from "../settings/roles.mjs";
import { sessionOf } from "../settings/run.mjs";
import { Digest, PLANS, treeOf } from "./schema.mjs";
import { taskFor } from "./text.mjs";

const Selection = Schema.Struct({ repos: Schema.Array(Schema.String) });

export const scoutsOf = (ctx, turn) =>
  Effect.gen(function* () {
    const { input, run, settings, refs, branch, places, worktrees, repos, names, about, prompts, headline, end } = ctx;
    const platform = places[PLATFORM].path;
    // Whether Engineering Principles takes every session a member can get. The platform was asked before.
    const sessions = sessionsIn(settings, presetOf, { workflow: EPIC, member: true, seamReview: input.seamReview });
    const lawful = new Set([PLATFORM]);
    const checkLaws = (list) => Effect.gen(function* () {
      for (const name of list.filter((repo) => !lawful.has(repo))) {
        lawful.add(name);
        const at = { refs: refs[name] };
        const laws = yield* step.try(`laws/${name}`, { returns: Schema.String, retry: READ_RETRY, asks: true }, places[name]
          ? whileThere(asLeft(run.id, onBranch({ ...treeOf(ctx, name), clean: true }, places[name].base)), tryPromise(() => checkPresets(places[name].path, sessions, at)))
          : tryPromise(() => checkPresetsAt(repos[name], sessions, at)));
        if (laws.outcome === "failed") return yield* end(laws.reason);
      }
    });
    let candidates = names;
    if (names.length > 5) {
      yield* checkLaws(names); // the selection already costs a session
      let brief = fill(prompts.select, { task: taskFor(ctx), repos: about(names), platform, branch, quiet: QUIET });
      for (let n = 1; ; n++) {
        const selection = yield* turn(`select-${n}`, Selection, brief);
        if (!selection) return { stop: "the owner ended the run or withdrew the question when the architect gave no result" };
        candidates = selection.repos;
        if (candidates.length && new Set(candidates).size === candidates.length && candidates.every((name) => names.includes(name))) break;
        if (n === PLANS) return { stop: "the architect gave no valid selection of repositories" };
        brief = "Select at least one repository from the given list, each name once. Return the selection again.";
      }
    }
    const found = new Map();
    const scout = (selected, head) => Effect.gen(function* () {
      const fresh = selected.filter((name) => !found.has(name));
      yield* worktrees(fresh);
      yield* checkLaws(fresh);
      const results = yield* Effect.all(
        fresh.map((name) =>
          oneShot(run.id, `scout-${name}`, {
            project: repos[name].path,
            reads: { repo: places[name].path, commit: name === PLATFORM ? head : places[name].base },
            ...sessionOf(settings, "scout"), refs: refs[name],
            title: `${headline} · scout ${name}`,
            timeout: SCOUT_TIMEOUT,
            quiet: QUIET,
            returns: Digest,
            brief: fill(prompts.scout, { task: taskFor(ctx, [name]), repo: name, others: about(names.filter((n) => n !== name)), platform, head, quiet: QUIET }),
            leads: [ctx.wish],
          }),
        ),
        { concurrency: FAN_OUT },
      );
      results.forEach((result, i) => {
        const name = fresh[i];
        const text = result.outcome === "done"
          ? `${result.value.involved ? "" : " (its scout holds it is not involved)"}\n${result.value.digest}`
          : `\n(no digest: ${result.notice})`;
        found.set(name, `### \`${name}\`${text}`);
      });
      return fresh.map((name) => found.get(name)).join("\n\n");
    });
    yield* scout(candidates, repos[PLATFORM].base);
    return { selected: candidates, scout, digests: () => [...found.values()].join("\n\n") };
  });
