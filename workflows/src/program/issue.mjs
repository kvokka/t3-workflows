// The issue a program opens itself and the issue of a milestone, a sub-issue of the program's (program.mjs).
import { Issue, foundIssue, marker, ownIssue, readIssue, subIssue, subIssues } from "../github/github.mjs";
import { isAbsolute } from "node:path";
import { resolveCommit } from "../runs/worktrees.mjs";
import { goalPath, regularPath } from "../project/map.mjs";
import { rejectSize, tooLarge } from "../github/saved-input.mjs";
import { git } from "../engine/shell.mjs";
import { READ_RETRY, step, tryPromise } from "../engine/step.mjs";

// Pin the name and the root commit together, before GitHub can pause the run.
// A new machine recovering from the issue can use its title even after PRD retirement.
const Name = Schema.Struct({ initialRoot: Schema.String, headline: Schema.String, file: Schema.optional(Schema.String) });
export const programName = ({ root, base, goal, program }, id) =>
  step("headline", { returns: Schema.NullOr(Name) }, Effect.gen(function* () {
    const entry = T3.store.entry(`program/${id}/name`, Name);
    const saved = Option.getOrNull(yield* entry.get);
    if (saved || program) return saved;
    const initialRoot = yield* resolveCommit(root, base ?? "HEAD");
    const file = goalPath(root, goal);
    const found = file && (yield* tryPromise(() => regularPath(root, file, initialRoot, "Goal")));
    const heading = found && /^#[ \t]+(.+)$/m.exec(yield* git(root, "cat-file", "blob", `${initialRoot}:${file}`))?.[1];
    const title = heading || (found || isAbsolute(goal.trim()) || file === "PRD.md" ? "Program" : goal.trim().split("\n")[0]);
    const name = { initialRoot, headline: title.trim().slice(0, 60) || "Program", ...(found && { file }) };
    return (yield* entry.update((current) => Option.getOrNull(current) ?? name)).value;
  }));

const programBody = (branch) =>
  `Built milestone by milestone by the T3 workflow \`program\` on the branch \`${branch}\` of the root and of every repository. Each milestone is a sub-issue and a comment here; the pull requests from \`${branch}\` stay drafts until the goal is reached, and merging them is the owner's.`;

// Pin the history before creating an issue. A missing URL means the program has to find or
// create its issue, even after a lost response or a restart.
const History = Schema.Struct({ url: Schema.optional(Schema.String) });
const history = (id) => T3.store.entry(`program/${id}/issue`, History);

const onGitHub = (root) => Effect.gen(function* () {
  if (!(yield* git(root, "remote")).split("\n").includes("origin")) return false;
  // Git expands insteadOf aliases. Accept both ssh://git@host/path and git@host:path.
  const origin = yield* git(root, "remote", "get-url", "origin");
  const host = /^(?:\w+:\/\/)?(?:[^/@]+@)?([^/:]+)[:/]/.exec(origin)?.[1].toLowerCase();
  return host === "github.com" || host === "ssh.github.com" || (!!host && host === process.env.GH_HOST);
});

export const programIssue = (input, id, headline, run) => Effect.gen(function* () {
  const { root, issue } = input;
  const supplied = issue ? yield* step("issue", { returns: Issue, retry: READ_RETRY }, readIssue(root, issue)) : null;
  // null: the program has nowhere to report, so nothing is pinned.
  const pinned = yield* step("history", { returns: Schema.NullOr(History) }, Effect.gen(function* () {
    const entry = history(id);
    let saved = yield* entry.get;
    if (Option.isNone(saved)) {
      if (!supplied && !(yield* onGitHub(root))) return null;
      saved = yield* entry.update((current) => Option.getOrNull(current) ?? (supplied ? { url: supplied.url } : {}));
    }
    if (supplied && saved.value.url !== supplied.url)
      return yield* Effect.fail(new Error(`Program ${id} cannot switch its history to ${issue}`));
    return saved.value;
  }));
  if (pinned === null)
    return yield* T3.stop(`A program reports to an issue on GitHub, and ${root} has no GitHub origin. Give the root a GitHub origin or pass \`issue\`, the address of an issue, and start the program again.`);
  const { url } = pinned;
  if (input.milestone === undefined && tooLarge("program", input))
    return yield* rejectSize("program", input, url, run);
  if (supplied) return supplied;
  if (url) return yield* step("issue", { returns: Issue, retry: READ_RETRY }, readIssue(root, url));
  // The step may have saved the URL but lost its journal result.
  return yield* step("issue", { returns: Issue }, Effect.gen(function* () {
    const known = Option.getOrNull(yield* history(id).get);
    if (!known) return yield* Effect.fail(new Error(`Missing GitHub history for program ${id}`));
    if (known.url) return yield* readIssue(root, known.url);
    const made = yield* ownIssue(root, marker("program", id), headline, programBody(`program/${id}`));
    if (!made.url) return yield* Effect.fail(new Error(`GitHub returned no issue URL for program ${id}`));
    const saved = yield* history(id).update((current) => {
      const held = Option.getOrNull(current);
      return held?.url === undefined ? { url: made.url } : held;
    });
    if (saved.value.url !== made.url)
      return yield* Effect.fail(new Error(`Program ${id} already reports to ${saved.value.url}`));
    return made;
  }));
});

export const cancelIssue = ({ root, issue }, id) => Effect.gen(function* () {
  const saved = yield* history(id).get;
  if (Option.isNone(saved)) return issue ?? null;
  if (saved.value.url !== undefined) return saved.value.url;
  return (yield* foundIssue(root, marker("program", id)))?.url ?? null;
});

const HELD = 100; // the sub-issues GitHub takes under one issue

// The address of the milestone's issue, made or brought up to date (`subIssue` of lib/github.mjs); null when the
// program's `issue` is full without it. That refusal is for good, so the run ends on it, and it is found before the
// new issue is opened; any other failure is the step's, which T3 runs again.
export const milestoneIssue = (cwd, issue, mark, title, body) =>
  Effect.gen(function* () {
    const held = yield* subIssues(cwd, issue);
    if (held.length >= HELD && !held.includes((yield* foundIssue(cwd, mark))?.url)) return null;
    return yield* subIssue(cwd, issue, mark, title, body);
  });
