// Check the architect's citations against what the program merged. Only the architect can judge what they prove.
import { dirname, join } from "node:path";
import { checkedGate, ciOfProject } from "../ci/ci.mjs";
import { finalCI, onceReady, passedCI } from "../ci/final.mjs";
import { exec } from "../engine/exec.mjs";
import { CI_LIMIT } from "../engine/slots.mjs";
import { step, withAdvice } from "../engine/step.mjs";
import { bullets } from "../engine/text.mjs";
import { git, Tree } from "../git/tree.mjs";
import { retirement } from "../planning/changes.mjs";
import { goalPath, PRD, ROADMAP } from "../project/goal.mjs";
import { PLATFORM } from "../project/platform.mjs";
import { checkMap } from "./places.mjs";

const refuse = (reason) => Effect.fail(new Error(reason));

// Keep leading blank lines when counting from the start of a file.
const blob = (path, spec) =>
  Effect.flatMap(exec("git", ["cat-file", "blob", spec], path), (r) =>
    r.code === 0 ? Effect.succeed(r.stdout) : refuse(`Cannot read ${spec} (git cat-file exited ${r.code}).`));

// Links relative to their page or to the root of the repository, including reference definitions. The roadmap and agent
// instructions can also point to the goal by name. A rule about the PRD lifecycle can still mention the name.
const pointers = (cwd, ref) =>
  Effect.gen(function* () {
    const found = yield* exec("git", ["grep", "-IlzF", PRD, ref, "--", ...["md", "mdx", "markdown", "html", "htm"].map((end) => `:(icase)*.${end}`)], cwd);
    if (found.code === 1) return [];
    if (found.code !== 0) return yield* refuse(found.out.trim());
    const left = [];
    for (const spec of found.stdout.split("\0").filter(Boolean)) {
      const file = spec.slice(ref.length + 1);
      const text = yield* blob(cwd, spec);
      const links = text.matchAll(/(?:\]\(|^ *\[[^\]]+\]:|\b(?:[hH][rR][eE][fF]|[sS][rR][cC])\s*=)\s*[<"']?([^\s<>()#?"']*PRD\.md)(?=[#?>)\s"']|$)/gm);
      const linked = [...links].some(([, link]) => join(link.startsWith("/") ? "." : dirname(file), link) === PRD);
      const named = [ROADMAP, "AGENTS.md", "CLAUDE.md"].includes(file) && /(?:^|[\s`'"@])(?:\.\.?\/)*PRD\.md\b/m.test(text);
      if (linked || named) left.push(file);
    }
    return left;
  });

export const prdGoal = ({ project, goal }) => goalPath(project, goal) === PRD;

const Revisions = Schema.Record(Schema.String, Schema.String);
export const Goal = Schema.NullOr(Schema.Struct({ coverage: Schema.String, heads: Revisions, prdDiff: Schema.optional(Schema.String) }));

// A saved verdict cannot cover commits that arrived while the reviewer worked or a publication paused.
export const verifyGoal = ({ setup, branch }, { heads }) =>
  Effect.gen(function* () {
    for (const [name, path] of Object.entries(setup.places)) {
      const head = yield* git(path, "rev-parse", `refs/heads/${branch}`);
      if (head !== heads[name]) return yield* Effect.fail(withAdvice(`${name}: reviewed ${heads[name]}, but ${branch} now points at ${head}`, "Move that branch back"));
    }
  });

// What to tell a planner whose commit `head` leaves the program without the text of its open goal, "" for nothing. A goal in words can look like the name of a
// file. It was one where the run that began the program found it (`goalFile`), or where the program starts or this plan began.
export const openGoal = ({ input, setup, goalFile }, head) => Effect.gen(function* () {
  const file = goalPath(input.project, input.goal);
  const stands = (at) => Effect.map(exec("git", ["cat-file", "blob", `${at}:${file}`], setup.worktree), ({ code, stdout }) => code === 0 && !!stdout.trim());
  if (!file || (yield* stands(head))) return "";
  let known = prdGoal(input) || goalFile === file;
  for (const at of [setup.bases?.[PLATFORM], setup.heads[PLATFORM]]) known ||= !!at && (yield* stands(at));
  return known ? `Restore the open goal in ${file} before planning more work.` : "";
});

export const checkGoal = ({ input, branch, setup }, { done, note, coverage, prdSource }, heads) =>
  Effect.gen(function* () {
    const cwd = setup.worktree;
    if (!done) return null;
    if (!note.trim()) return yield* refuse("Give the owner a nonempty final note.");
    if (!coverage?.length) return yield* refuse("Give coverage for each goal criterion.");
    const ref = heads[PLATFORM];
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
    let prdDiff;
    if (prdGoal(input)) {
      if (yield* git(cwd, "ls-tree", ref, "--", "PRD.md")) return yield* refuse(`PRD.md is still on ${branch}.`);
      const retired = yield* retirement(cwd, setup.bases[PLATFORM], ref);
      if (!retired) return yield* refuse(`No retirement of PRD.md found on ${branch}.`);
      const source = yield* git(cwd, "rev-parse", `${retired}^`);
      if (source !== prdSource || !(yield* blob(cwd, `${source}:PRD.md`)).trim())
        return yield* refuse("Give prdSource as the full parent commit of the retirement, with a readable PRD.md.");
      const left = yield* pointers(cwd, ref);
      if (left.length) return yield* refuse(`Pointers to PRD.md remain in ${left.join(", ")}.`);
      prdDiff = yield* git(cwd, "diff", "--no-ext-diff", "--no-textconv", "--no-color", "--text", setup.bases[PLATFORM], source, "--", "PRD.md");
      evidence.push(`\`${source}:PRD.md\``);
    } else if (prdSource !== undefined) return yield* refuse("Leave prdSource out for a goal other than PRD.md.");
    return { coverage: bullets(evidence), heads, ...(prdDiff && { prdDiff }) };
  });

// CI of every repository the program changed, at the commits the goal is claimed for. A result the last loop or gate left
// for the same commit and command counts. The run has just seen each of them clean there or never worked in it. So a change is
// of somebody else: it waits for them, and never for the architect, who would take it away. Where CI failed, the result has the
// platform (`left`) and the others by their paths (`beside`) as it left them.
export const finalGate = ({ branch, input, setup, run }, { heads }, name) =>
  Effect.gen(function* () {
    const stepName = (repo) => repo === PLATFORM ? name : `${name}/${repo}`;
    // The log, with the reason and the worktree as CI left it where that failed.
    const Checked = Schema.Struct({ log: Schema.String, red: Schema.optional(Schema.Struct({ reason: Schema.String, left: Tree })) });
    const check = (repo) => {
      const head = heads[repo], worktree = setup.places[repo];
      const project = { repo, worktree, head, creator: branch };
      const checking = Effect.gen(function* () {
        if (repo === PLATFORM) yield* checkMap(input, head, setup);
        const ci = yield* ciOfProject(worktree, head, true);
        const proof = checkedGate(worktree, branch);
        const checked = Option.getOrNull(yield* proof.get);
        if (checked?.head === head && checked.ci === ci) return { log: checked.log };
        yield* proof.delete;
        const { code, log, excerpt, left, ...result } = yield* finalCI(project, branch, stepName(repo), run);
        if (passedCI({ code, ...result }, head)) {
          yield* proof.set({ ci, head, log });
          return { log };
        }
        const rest = left.dirty ? `\nTake what CI left in ${worktree} out of it.` : "";
        return { log, red: { reason: `${repo} CI for ${head} failed (exit ${code}). See ${log}.${excerpt}${rest}`, left } };
      });
      return Effect.map(step.try(stepName(repo), { returns: Checked, asks: true }, onceReady(run, project, branch, stepName(repo), checking)),
        ({ outcome, reason, value }) => value?.red ? { outcome: "failed", ...value.red } : { outcome, reason, value: value?.log });
    };
    const first = yield* check(PLATFORM);
    if (first.outcome === "failed") return { ...first, step: name };
    const members = Object.keys(heads).filter((repo) => repo !== PLATFORM && heads[repo] !== setup.bases[repo]);
    const results = yield* Effect.all(members.map(check), { concurrency: CI_LIMIT });
    const failed = members.filter((_, i) => results[i].outcome === "failed").map(stepName);
    if (!failed.length) return first;
    const { reason } = results.find((r) => r.outcome === "failed");
    const beside = Object.fromEntries(members.map((repo, i) => [setup.places[repo], results[i].left]).filter(([, left]) => left));
    return { outcome: "failed", step: failed.join(", "), beside, reason: `Failed steps: ${failed.join(", ")}. ${reason}` };
  });
