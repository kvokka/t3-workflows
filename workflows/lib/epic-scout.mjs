// Each repository gets one scout. A later draft can expand the selection without repeating earlier sessions.
import { FAN_OUT } from "./parallel.mjs";
import { oneShot } from "./persist.mjs";
import { SCOUT, QUIET } from "./sessions.mjs";
import { Digest, PLANS, SCOUT_TIMEOUT } from "./epic-schema.mjs";
import { fill } from "./shell.mjs";
import { taskFor } from "./epic-text.mjs";

const Selection = Schema.Struct({ repos: Schema.Array(Schema.String) });

export const scoutsOf = (ctx, turn) =>
  Effect.gen(function* () {
    const { input, run, branch, places, worktree, repos, names, about, inRepo, prompts, headline } = ctx;
    const root = places.root.path;
    let candidates = names;
    if (names.length > 5) {
      let brief = fill(prompts.select, { task: taskFor(ctx), repos: about(names), root, branch, quiet: QUIET });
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
      for (const name of fresh) places[name] ??= yield* worktree(name);
      const results = yield* Effect.all(
        fresh.map((name) =>
          oneShot(run.id, `scout-${name}`, {
            project: repos[name].path,
            workspace: inRepo(name),
            model: input.scout ?? SCOUT,
            title: `${headline} · scout ${name}`,
            timeout: SCOUT_TIMEOUT,
            quiet: QUIET,
            returns: Digest,
            brief: fill(prompts.scout, { task: taskFor(ctx, [name]), repo: name, about: repos[name].about, others: about(names.filter((n) => n !== name)), root, head, quiet: QUIET }),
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
    yield* scout(candidates, repos.root.base);
    return { selected: candidates, scout, digests: () => [...found.values()].join("\n\n") };
  });
