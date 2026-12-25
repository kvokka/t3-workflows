// Each repository gets one scout. A later draft can expand the selection without repeating earlier sessions.
import { FAN_OUT } from "../engine/slots.mjs";
import { READ_RETRY, step, tryPromise } from "../engine/step.mjs";
import { fill } from "../engine/text.mjs";
import { PLATFORM } from "../project/platform.mjs";
import { checkPresets } from "../project/principles.mjs";
import { QUIET, SCOUT_TIMEOUT } from "../sessions/limits.mjs";
import { oneShot } from "../sessions/persist.mjs";
import { sessionOf } from "../settings/run.mjs";
import { Digest, PLANS } from "./schema.mjs";
import { taskFor } from "./text.mjs";

const Selection = Schema.Struct({ repos: Schema.Array(Schema.String) });

export const scoutsOf = (ctx, turn) =>
  Effect.gen(function* () {
    const { run, settings, refs, branch, places, worktrees, repos, names, about, inRepo, prompts, headline, end } = ctx;
    const platform = places[PLATFORM].path;
    let candidates = names;
    if (names.length > 5) {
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
      // The platform's own session was checked before the plan.
      for (const name of fresh.filter((repo) => repo !== PLATFORM)) {
        const laws = yield* step.try(`laws-${name}`, { returns: Schema.String, retry: READ_RETRY },
          tryPromise(() => checkPresets(places[name].path, ["coder"], refs[name])));
        if (laws.outcome === "failed") return yield* end(laws.reason);
      }
      const results = yield* Effect.all(
        fresh.map((name) =>
          oneShot(run.id, `scout-${name}`, {
            project: repos[name].path,
            workspace: inRepo(name),
            ...sessionOf(settings, "scout"), refs: refs[name],
            title: `${headline} · scout ${name}`,
            timeout: SCOUT_TIMEOUT,
            quiet: QUIET,
            returns: Digest,
            brief: fill(prompts.scout, { task: taskFor(ctx, [name]), repo: name, others: about(names.filter((n) => n !== name)), platform, head, quiet: QUIET }),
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
