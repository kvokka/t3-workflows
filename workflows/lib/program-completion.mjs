// Check the architect's citations against what the program merged. Only the architect can judge what they prove.
import { mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { goalPath } from "./project.mjs";
import { CI_LIMIT } from "./parallel.mjs";
import { step } from "./step.mjs";
import { rootAt } from "./epic-rules.mjs";
import { consumers, finalCI, passedCI } from "./final-ci.mjs";
import { checkedGate, ciOfProject } from "./review-loop-ci.mjs";
import { checkMap } from "./program-places.mjs";
import { runFiles } from "./run-files.mjs";
import { bullets, exec, git } from "./shell.mjs";

const refuse = (reason) => Effect.fail(new Error(reason));

// Keep leading blank lines when counting from the start of a file.
const blob = (path, spec) =>
  Effect.flatMap(exec("git", ["cat-file", "blob", spec], path), (r) =>
    r.code === 0 ? Effect.succeed(r.stdout) : refuse(`Cannot read ${spec} (git cat-file exited ${r.code}).`));

// Links relative to their page or to the root, including reference definitions. The roadmap and agent
// instructions can also point to the goal by name. A rule about the PRD lifecycle can still mention the name.
const pointers = (root, ref, roadmap) =>
  Effect.gen(function* () {
    const found = yield* exec("git", ["grep", "-IlzF", "PRD.md", ref, "--", "*.md", `:(literal)${roadmap}`], root);
    if (found.code === 1) return [];
    if (found.code !== 0) return yield* refuse(found.out.trim());
    const left = [];
    for (const spec of found.stdout.split("\0").filter(Boolean)) {
      const file = spec.slice(ref.length + 1);
      const text = yield* blob(root, spec);
      const links = text.matchAll(/(?:\]\(|^ *\[[^\]]+\]:)\s*<?([^\s<>()#?]*PRD\.md)(?=[#?>)\s]|$)/gm);
      const linked = [...links].some(([, link]) => join(link.startsWith("/") ? "." : dirname(file), link) === "PRD.md");
      const named = [roadmap, "AGENTS.md", "CLAUDE.md"].includes(file) && /(?:^|[\s`'"])(?:\.\.?\/)*PRD\.md\b/m.test(text);
      if (linked || named) left.push(file);
    }
    return left;
  });

export const prdGoal = ({ root, goal }) => goalPath(root, goal) === "PRD.md";

const Revisions = Schema.Record(Schema.String, Schema.String);
export const Goal = Schema.NullOr(Schema.Struct({ coverage: Schema.String, heads: Revisions }));

// A saved verdict cannot cover commits that arrived while the reviewer worked or a publication paused.
export const verifyGoal = ({ setup, branch }, { heads }) =>
  Effect.gen(function* () {
    for (const [name, path] of Object.entries(setup.places)) {
      const head = yield* git(path, "rev-parse", `refs/heads/${branch}`);
      if (head !== heads[name]) return yield* refuse(`${name}: reviewed ${heads[name]}, but ${branch} now points at ${head}.`);
    }
  });

export const checkGoal = ({ input, branch, setup }, { done, note, coverage, prdSource }) =>
  Effect.gen(function* () {
    const branchRef = `refs/heads/${branch}`;
    const root = setup.worktree;
    if (!done) {
      // If a retry uncovers unfinished work after retirement, the next planner still needs the goal.
      if (!(yield* blob(root, `${branchRef}:PRD.md`)).trim()) return yield* refuse("Restore the open goal in PRD.md before planning more work.");
      return null;
    }
    if (!note.trim()) return yield* refuse("Give the owner a nonempty final note.");
    if (!coverage?.length) return yield* refuse("Give coverage for each goal criterion.");
    const heads = {};
    for (const [name, path] of Object.entries(setup.places)) {
      heads[name] = yield* git(path, "rev-parse", branchRef);
    }
    const ref = heads.root;
    const files = new Map();
    const evidence = [];
    for (const { criterion, repo, file, line } of coverage) {
      if (!criterion.trim() || !Object.hasOwn(setup.places, repo) || !file.trim() || !Number.isSafeInteger(line) || line < 1)
        return yield* refuse("Each coverage entry needs a criterion, a program repository, a file and a positive line number.");
      const key = `${repo}/${file}`;
      if (!files.has(key)) files.set(key, (yield* blob(setup.places[repo], `${heads[repo]}:${file}`)).split("\n"));
      if (!files.get(key)[line - 1]?.trim()) return yield* refuse(`No evidence at ${key}:${line} on ${branch}.`);
      evidence.push(`${criterion.trim()} — \`${key}:${line}\``);
    }
    if (prdGoal(input)) {
      if (yield* git(root, "ls-tree", ref, "--", "PRD.md")) return yield* refuse(`PRD.md is still on ${branch}.`);
      // A retry may be several commits past retirement. Ignore deletions inherited from the base.
      const range = `${setup.bases.root}..${ref}`;
      const retired = yield* git(input.root, "log", "-1", "--first-parent", "--no-renames", "--diff-filter=D",
        "--format=%H", "--end-of-options", range, "--", "PRD.md");
      if (!retired) return yield* refuse(`No retirement of PRD.md found on ${branch}.`);
      const source = yield* git(root, "rev-parse", `${retired}^`);
      if (source !== prdSource || !(yield* blob(root, `${source}:PRD.md`)).trim())
        return yield* refuse("Give prdSource as the full parent commit of the retirement, with a readable PRD.md.");
      const left = yield* pointers(root, ref, setup.roadmap);
      if (left.length) return yield* refuse(`Pointers to PRD.md remain in ${left.join(", ")}.`);
      evidence.push(`\`${source}:PRD.md\``);
    } else if (prdSource !== undefined) return yield* refuse("Leave prdSource out for a goal other than the root PRD.md.");
    return { coverage: bullets(evidence), heads };
  });

// Include members changed in earlier milestones. Their shared checks can change up to retirement.
export const finalGate = ({ branch, input, setup, run }, { heads }, name) =>
  Effect.gen(function* () {
    const root = { head: heads.root, worktree: setup.worktree };
    const stepName = (repo) => repo === "root" ? name : `${name}/${repo}`;
    const check = (repo) => step.try(stepName(repo), { returns: Schema.String }, Effect.gen(function* () {
      if (repo === "root") yield* checkMap(input, root.head, setup);
      const head = heads[repo];
      const worktree = setup.places[repo];
      const rootHead = repo === "root" ? undefined : root.head;
      yield* rootAt(worktree, branch, head);
      const gate = yield* ciOfProject(worktree, head);
      const proof = checkedGate(worktree, branch);
      const checked = Option.getOrNull(yield* proof.get);
      if (checked?.head === head && checked.rootHead === rootHead &&
          checked.ci === gate.ci && checked.fix === gate.fix) {
        return checked.log;
      }
      yield* Effect.promise(() => mkdir(runFiles(run.id), { recursive: true, mode: 0o700 }));
      yield* proof.delete;
      const result = yield* finalCI({ repo, worktree }, root, branch, gate.ci, join(runFiles(run.id), "ci"));
      if (!passedCI(result, head))
        return yield* refuse(`${repo === "root" ? "Root" : repo} CI for ${head} failed (exit ${result.code}). See ${result.log}.${result.excerpt}`);
      yield* proof.set({ ...gate, head, ...(rootHead && { rootHead }), log: result.log });
      return result.log;
    }));
    const first = yield* check("root");
    if (first.outcome === "failed") return { ...first, step: name };
    const names = Object.keys(heads).filter((repo) => repo !== "root");
    if (!names.length) return first;
    const unchanged = names.filter((repo) => heads[repo] === setup.bases[repo]);
    const affected = yield* consumers(`${name}-shared`, root, setup.bases.root, unchanged);
    const members = names.filter((repo) => heads[repo] !== setup.bases[repo] || affected.includes(repo));
    const results = yield* Effect.all(members.map(check), { concurrency: CI_LIMIT });
    const failed = members.filter((_, i) => results[i].outcome === "failed").map(stepName);
    if (!failed.length) return first;
    const { reason } = results.find((r) => r.outcome === "failed");
    return { outcome: "failed", step: failed.join(", "), reason: `Failed steps: ${failed.join(", ")}. ${reason}` };
  });
