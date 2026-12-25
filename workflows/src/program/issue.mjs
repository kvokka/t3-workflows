// The issue a program opens itself and the issue of a milestone, a sub-issue of the program's.
import { READ_RETRY, step, tryPromise } from "../engine/step.mjs";
import { commitOf } from "../git/read.mjs";
import { git } from "../git/tree.mjs";
import { marker } from "../github/gh.mjs";
import { foundIssue, Issue, lookForIssue, ownIssue, readIssue, subIssue, subIssues, upFrom } from "../github/issues.mjs";
import { madeHere } from "../github/proof.mjs";
import { rejectSize, tooLarge } from "../github/saved-input.mjs";
import { goalFile, PRD } from "../project/goal.mjs";
import { hostIn } from "../project/platform.mjs";
import { identityOf } from "../settings/run.mjs";
import { ProgramInput, tagOf } from "./keys.mjs";
import { isAbsolute } from "node:path";

// Pin the name and the starting commit together, before GitHub can pause the run.
// A new machine recovering from the issue can use its title even after PRD retirement.
const Name = Schema.Struct({ start: Schema.String, headline: Schema.String, file: Schema.optional(Schema.String) });
export const programName = ({ project, base, goal, program }, id) =>
  step("headline", { returns: Schema.NullOr(Name) }, Effect.gen(function* () {
    const entry = T3.store.entry(`program/${id}/name`, Name);
    const saved = Option.getOrNull(yield* entry.get);
    if (saved || program) return saved;
    const { start, found } = yield* tryPromise(async () => {
      const start = await commitOf(project, base ?? "HEAD");
      return { start, found: await goalFile(project, goal, start) };
    });
    const heading = found && /^#[ \t]+(.+)$/m.exec(found.text ?? "")?.[1];
    const title = heading || (found || isAbsolute(goal.trim()) || goal.trim() === PRD ? "Program" : goal.trim().split("\n")[0]);
    const name = { start, headline: title.trim().slice(0, 60) || "Program", ...(found && { file: found.file }) };
    return (yield* entry.update((current) => Option.getOrNull(current) ?? name)).value;
  }));

const programBody = (branch) =>
  `Built milestone by milestone by the T3 workflow \`program\` on the branch \`${branch}\` of every repository. Each milestone is a sub-issue and a comment here; the pull requests from \`${branch}\` stay drafts until the goal is reached, and merging them is the owner's.`;

// Pin the history before creating an issue. A missing URL means the program has to find or
// create its issue, even after a lost response or a restart.
const History = Schema.Struct({ url: Schema.optional(Schema.String) });
const history = (id) => T3.store.entry(`program/${id}/issue`, History);

// Whether the program `id` of this T3 reports to `url` or to an issue above it, as a milestone and a member's issue have it.
// null: this T3 has no word of its issue. An id alone proves nothing. Another T3 can have given it as well, and a person can
// start a program under any.
export const reportsTo = (cwd, id, url) => Effect.gen(function* () {
  const saved = Option.getOrNull(yield* history(id).get);
  if (!saved) return null;
  if (saved.url === url) return true;
  const issues = yield* upFrom(cwd, url);
  if (saved.url) return issues.includes(saved.url);
  // The run stopped between the creation of its issue and the record of it.
  for (const issue of issues) if (yield* madeHere(issue, marker("program", id))) return true;
  return null;
});

const onGitHub = (cwd) => Effect.gen(function* () {
  if (!(yield* git(cwd, "remote")).split("\n").includes("origin")) return false;
  const host = hostIn(yield* git(cwd, "remote", "get-url", "origin"));
  return host === "github.com" || host === "ssh.github.com" || (!!host && host === process.env.GH_HOST);
});

export const programIssue = (input, id, headline, run, settings) => Effect.gen(function* () {
  const { project, issue } = input;
  const supplied = issue ? yield* step("issue", { returns: Issue, retry: READ_RETRY }, readIssue(project, issue, settings.commands.identity)) : null;
  // null: the program has nowhere to report, so nothing is pinned.
  const pinned = yield* step("history", { returns: Schema.NullOr(History) }, Effect.gen(function* () {
    const entry = history(id);
    let saved = yield* entry.get;
    if (Option.isNone(saved)) {
      if (!supplied && !(yield* onGitHub(project))) return null;
      saved = yield* entry.update((current) => Option.getOrNull(current) ?? (supplied ? { url: supplied.url } : {}));
    }
    if (supplied && saved.value.url !== supplied.url)
      return yield* Effect.fail(new Error(`Program ${id} cannot switch its history to ${issue}`));
    return saved.value;
  }));
  if (pinned === null)
    return yield* T3.stop(`A program reports to an issue on GitHub, and ${project} has no GitHub origin. Give it one, then start the program again.`);
  // The tag leads commands and other runs to this one. So it comes once the issue is known to be the one of the program.
  yield* T3.tags([tagOf(id)]);
  const { url } = pinned;
  if (!input.chain && tooLarge(ProgramInput, input, settings))
    return yield* rejectSize("program", input, url, run);
  if (supplied) return supplied;
  if (url) return yield* step("issue", { returns: Issue, retry: READ_RETRY }, readIssue(project, url, settings.commands.identity));
  // The step may have saved the URL but lost its journal result. A second run of the program can get here before it learns
  // that this one works, so one run at a time looks for the issue and opens it.
  return yield* T3.within("program-issue", { limit: 1 }, step("issue", { returns: Issue }, Effect.gen(function* () {
    const known = Option.getOrNull(yield* history(id).get);
    if (!known) return yield* Effect.fail(new Error(`Missing GitHub history for program ${id}`));
    if (known.url) return yield* readIssue(project, known.url, settings.commands.identity);
    const made = yield* ownIssue(run, project, marker("program", id), headline, programBody(`program/${id}`));
    if (!made.url) return yield* Effect.fail(new Error(`GitHub returned no issue URL for program ${id}`));
    const saved = yield* history(id).update((current) => {
      const held = Option.getOrNull(current);
      return held?.url === undefined ? { url: made.url } : held;
    });
    if (saved.value.url !== made.url)
      return yield* Effect.fail(new Error(`Program ${id} already reports to ${saved.value.url}`));
    return made;
  })));
});

export const cancelIssue = ({ project, issue }, id, run) => Effect.gen(function* () {
  const saved = yield* history(id).get;
  if (Option.isNone(saved)) return issue ?? null;
  const { url } = saved.value;
  // A run that was given another issue than the program has never got further, and that one hears nothing of it.
  if (url !== undefined) return issue && issue.toLowerCase() !== url.toLowerCase() ? null : url;
  // An issue that only might be the program's gets no word of its end.
  return (yield* lookForIssue(project, marker("program", id), yield* identityOf(run))).issue?.url ?? null;
});

const HELD = 100; // the sub-issues GitHub takes under one issue

// The address of the milestone's issue, made or brought up to date; null when the
// program's `issue` is full without it. That refusal is for good, so the run ends on it, and it is found before the
// new issue is opened; any other failure is the step's, which T3 runs again.
export const milestoneIssue = (run, cwd, issue, mark, title, body) =>
  Effect.gen(function* () {
    const held = yield* subIssues(cwd, issue);
    if (held.length >= HELD && !held.includes((yield* foundIssue(cwd, mark, yield* identityOf(run)))?.url)) return null;
    return yield* subIssue(run, cwd, issue, mark, title, body);
  });
