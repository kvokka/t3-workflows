// The start of a run of review-loop.mjs: the place it works in, and the traps of its repository that every session of
// it is told.
import { homedir } from "node:os";
import { SUMMARIZER, SUMMARY_TIMEOUT } from "./sessions.mjs";
import { Pending, Sorted, pending, turn } from "./faq.mjs";
import { bullets, exec, fill, git, numbered, tree } from "./shell.mjs";
import { step } from "./step.mjs";

const { agent } = T3;
const S = Schema;

// The place of a run: the thread's worktree or the project's checkout, its branch, and the base the work is reviewed
// from; `inherited` is what it takes over of the run it continues.
export const placeOf = (input, inherited) =>
  Effect.gen(function* () {
    let worktree = input.worktree ?? input.project;
    if (!input.worktree && input.thread) {
      const shown = yield* exec("t3", ["thread", "show", input.thread, "--json"], homedir());
      if (shown.code !== 0)
        return yield* Effect.fail(new Error(`t3 thread show ${input.thread}: ${shown.out.trim()}`));
      worktree = JSON.parse(shown.stdout).thread.worktreePath ?? input.project;
    }
    // The coders commit everything in the tree: the owner's uncommitted work stays out of their commits. An
    // epic's worktree holds only the epic's own work, which the first coder takes over.
    const { dirty } = yield* tree(worktree);
    if (dirty > 0 && !input.epic)
      return yield* Effect.fail(new Error(`${worktree} has ${dirty} uncommitted paths: commit or stash them first`));
    const branch = yield* git(worktree, "rev-parse", "--abbrev-ref", "HEAD");
    const base =
      input.base || !inherited
        ? yield* git(worktree, "rev-parse", "--verify", `${input.base ?? "HEAD"}^{commit}`)
        : inherited.base;
    return { base, branch, worktree };
  });

// The traps of the repository (lib/faq.mjs): a judge sorts what the sessions of earlier runs reported, and the
// clock turns once for this run. Reports the judge did not sort wait for the next run. Gives the lines of the
// FAQ for the briefs.
export const trapsOf = ({ input, workspace, headline, prompts }) =>
  Effect.gen(function* () {
    const taken = yield* step("til", { returns: Pending }, pending(input.project));
    const sorted =
      taken.reports.length === 0
        ? null
        : yield* agent.try("faq-judge", {
            project: input.project,
            workspace,
            model: input.summarizer ?? SUMMARIZER,
            title: `${headline} · traps`,
            timeout: SUMMARY_TIMEOUT,
            returns: Sorted,
            brief: fill(prompts.faq, {
              reports: numbered(taken.reports.map((r) => r.fact)),
              facts: taken.facts.map((f) => `${f.id}. ${f.text}`).join("\n") || "(none yet)",
            }),
          });
    const faq = yield* step(
      "faq",
      { returns: S.Array(S.String) },
      turn(input.project, taken, sorted?.outcome === "done" ? sorted.value : null),
    );
    return bullets(faq) || "(none yet)";
  });
