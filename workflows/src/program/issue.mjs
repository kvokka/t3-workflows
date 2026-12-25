// The issue a program opens itself and the issue of a milestone, a sub-issue of the program's.
import { READ_RETRY, step, tryPromise } from "../engine/step.mjs";
import { commitOf } from "../git/read.mjs";
import { git } from "../git/tree.mjs";
import { marker, ownUrl } from "../github/gh.mjs";
import { foundIssue, Issue, lookForIssue, ownIssue, readIssue, subIssue, subIssues, upFrom } from "../github/issues.mjs";
import { milestoneMark } from "../github/markers.mjs";
import { madeHere } from "../github/proof.mjs";
import { sameIssue } from "../github/proven.mjs";
import { rejectSize, tooLarge } from "../github/saved-input.mjs";
import { goalFile, PRD } from "../project/goal.mjs";
import { hostIn } from "../project/platform.mjs";
import { identityOf, issueGiven } from "../settings/run.mjs";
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

// Which runs of the program `id` report to `url` or to an issue above it, as a milestone and a member's issue have it:
// `here(run)` for one by its id. `own`: the same for the issue this T3 keeps for the program, null where it keeps none. An id
// proves nothing: another T3 can have given it as well, and a person can start a program under any. `proven`: a run that the
// program started leads to it already, so its own issue counts.
export const reporters = (cwd, id, url, proven) => Effect.gen(function* () {
  const saved = Option.getOrNull(yield* history(id).get)?.url;
  const issues = proven && saved ? [saved] : yield* upFrom(cwd, url);
  const among = (address) => issues.some((issue) => sameIssue(issue, address));
  let own = saved ? among(saved) : null;
  // The program of this T3 made one of them. The run can have stopped before it attached or recorded that issue.
  for (const issue of own ? [] : issues) {
    const mark = yield* madeHere(issue);
    if (mark === marker("program", id) || milestoneMark(mark, id)) own = true;
  }
  return { own, here: (run) => Effect.map(issueGiven(run), (given) => given ? among(given) : own === true) };
});

const onGitHub = (cwd) => Effect.gen(function* () {
  if (!(yield* git(cwd, "remote")).split("\n").includes("origin")) return false;
  const host = hostIn(yield* git(cwd, "remote", "get-url", "origin"));
  return host === "github.com" || host === "ssh.github.com" || (!!host && host === process.env.GH_HOST);
});

// Why the program `id` cannot report where its input says, by what this T3 knows without GitHub; null for nothing.
const astray = ({ project, issue }, id) => Effect.gen(function* () {
  const saved = Option.getOrNull(yield* history(id).get)?.url;
  if (issue && saved && !sameIssue(issue, saved)) return `Program ${id} cannot switch its history to ${issue}`;
  const address = issue ?? saved;
  return address ? yield* Effect.catch(Effect.as(ownUrl(project, address), null), ({ message }) => Effect.succeed(message)) : null;
});

export const programIssue = (input, id, headline, run, settings) => Effect.gen(function* () {
  const { project, issue } = input;
  // The tag leads commands and other runs to this one, also while GitHub keeps it waiting. No other program gets it.
  const why = yield* step("home", { returns: Schema.NullOr(Schema.String), retry: READ_RETRY }, astray(input, id));
  if (why) return yield* T3.stop(why);
  yield* T3.tags([tagOf(id)]);
  const supplied = issue ? yield* step("issue", { returns: Issue, retry: READ_RETRY }, readIssue(project, issue, settings.commands.identity)) : null;
  // null: the program has nowhere to report, so nothing is pinned.
  const pinned = yield* step("history", { returns: Schema.NullOr(History) }, Effect.gen(function* () {
    const entry = history(id);
    let saved = yield* entry.get;
    if (Option.isNone(saved)) {
      if (!supplied && !(yield* onGitHub(project))) return null;
      saved = yield* entry.update((current) => Option.getOrNull(current) ?? (supplied ? { url: supplied.url } : {}));
    }
    // An earlier run was about to look for the issue of the program, and this one was given it.
    if (!saved.value.url && supplied?.mark === marker("program", id))
      saved = yield* entry.update((current) => Option.getOrNull(current)?.url ? current.value : { url: supplied.url });
    return saved.value;
  }));
  if (pinned === null)
    return yield* T3.stop(`A program reports to an issue on GitHub, and ${project} has no GitHub origin. Give it one, then start the program again.`);
  const { url } = pinned;
  // Another run of the program was faster.
  if (supplied && supplied.url !== url) return yield* T3.stop(`Program ${id} cannot switch its history to ${issue}`);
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
  // The issue hears nothing of a run that could not report there.
  if (url !== undefined) return (yield* astray({ project, issue }, id)) ? null : url;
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
