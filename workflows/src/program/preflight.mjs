// Where a run that goes on with a program would start, for a person who asks before the start. `resume.mjs` decides it in
// the run. This is the same choice for bin/check-project.mjs, which has none of T3's globals. It counts the same records
// (src/github/proven.mjs) and refuses with the same words. It fetches commits that origin has and this clone lacks. It
// moves no ref and writes nothing on GitHub or in T3's store.
import { realpath, stat } from "node:fs/promises";
import { basename, join } from "node:path";
import { t3Path } from "../engine/files.mjs";
import { tagOf } from "../engine/keys.mjs";
import { retried } from "../engine/network.mjs";
import { parsed } from "../engine/secrets.mjs";
import { bearsMark, gone, heldFrom } from "../git/holders.mjs";
import { changedIn, git, isAncestor, movedAlone, optional, resolve, stateOf, statusIn } from "../git/read.mjs";
import { worktreesIn } from "../git/registry.mjs";
import { verifier } from "../github/keys.mjs";
import {
  beginningAt, claiming, createdText, CREATION, editedSince, foreignIssue, issuesMade, markOf, othersBefore, pendingIssue, RECORDS, recordsKey, sameIssue,
} from "../github/proven.mjs";
import { accountOf, COMMENT } from "../github/said.mjs";
import { addressOf, ghRepoOf, originOf } from "../project/platform.mjs";
import { call, lastLine } from "../project/programs.mjs";
import { selectProjects, startsOf } from "./bases.mjs";
import { begunIn, closureOf, milestonesIn, sequenceOf } from "./milestones.mjs";
import { astray, homeless, ownMark, switched } from "./home.mjs";

export { programId } from "./bases.mjs";

const read = (file, args, options) => retried(async () => {
  const { code, stdout, stderr } = await call(file, args, options);
  if (code !== 0) throw new Error(code === "ENOENT" ? `${file} is not on PATH` : `${file} ${args.slice(0, 2).join(" ")}: ${lastLine(stderr || stdout) || code}`);
  return parsed(`${file} ${args.slice(0, 2).join(" ")}`, stdout);
});
// Every page of a connection of GitHub, whose place in an answer `of` names.
const nodesOf = async (env, cwd, query, variables, of) => (await read("gh", ["api", "graphql", "--paginate", "--slurp", "-f", `query=${query}`, ...variables], { cwd, env }))
  .flatMap(({ data }) => (of(data) ?? { nodes: [] }).nodes);

const ISSUES = `query($owner: String!, $name: String!, $endCursor: String) { repository(owner: $owner, name: $name) {
  issues(first: 100, after: $endCursor, orderBy: {field: CREATED_AT, direction: DESC}) {
    nodes { url body viewerDidAuthor lastEditedAt } pageInfo { hasNextPage endCursor } } } }`;
const ISSUE = "query($url: URI!) { resource(url: $url) { ... on Issue { url state body viewerDidAuthor } } }";
const COMMENTS = `query($url: URI!, $endCursor: String) { resource(url: $url) { ... on Issue {
  comments(first: 100, after: $endCursor) { nodes { ${COMMENT} } pageInfo { hasNextPage endCursor } } } } }`;

// What the store of T3 has under the keys that begin with `prefix`, by key.
const storeOf = async (cwd, prefix) => new Map((await read("t3", ["workflow", "store", "list", prefix, "--json"], { cwd })).map(({ key, value }) => [key, value]));

// The issue of the program: the one given, the one this T3 keeps for it (`kept`), or the one a run made for it. A run decides
// by the same rules (`programIssue` in issue.mjs, `lookForIssue` in src/github/issues.mjs). A program that was given an
// issue left no marker in its text. Null where a run would open one.
const issueOf = async (project, id, env, given, kept, verify) => {
  const stored = await storeOf(project, RECORDS);
  const markIn = (issue) => markOf(issue.url, issue, stored.get(recordsKey(issue.url)), verify);
  const ask = async (query, variables) => (await read("gh", ["api", "graphql", "-f", `query=${query}`, ...variables], { cwd: project, env })).data;
  const origin = await originOf(project);
  const why = astray({ id, given, kept, origin, cwd: project });
  if (why) throw new Error(why);
  if (given || kept?.url) {
    // GitHub takes an address in any case and form. The records are under its own.
    const { resource: issue } = await ask(ISSUE, ["-f", `url=${given ?? kept.url}`]);
    if (!issue?.url) throw new Error(`No issue at ${given ?? kept.url}`);
    // By the address of an issue, GitHub also gives a pull request.
    const none = foreignIssue(issue.url, origin, project);
    if (none) throw new Error(none);
    const other = switched({ id, issue: { url: issue.url, mark: await markIn(issue) }, kept });
    if (other) throw new Error(other);
    return issue.url;
  }
  const nowhere = kept ? null : await reportsNowhere(project);
  if (nowhere) throw new Error(nowhere);
  const mark = ownMark(id);
  const REPOSITORY = ["-F", "owner={owner}", "-F", "name={repo}"];
  for (const known of issuesMade(stored, env.GH_REPO, mark)) if ((await ask(ISSUE, ["-f", `url=${known}`])).resource?.url) return known;
  const issues = await nodesOf(env, project, ISSUES, REPOSITORY, (data) => data.repository?.issues);
  for (const issue of claiming(issues, mark)) if (await markIn(issue) === mark) return issue.url;
  const at = beginningAt(env.GH_REPO, mark);
  const begun = (await storeOf(project, at)).get(at);
  const first = new Map();
  for (const issue of editedSince(issues, begun)) first.set(issue.url, await markIn(issue) ? "" : createdText((await ask(CREATION, ["-f", `url=${issue.url}`])).resource));
  const asking = othersBefore(issues, begun, first);
  let next = asking.next();
  while (!next.done) next = asking.next(await ask(next.value, REPOSITORY));
  const { issue, unsure } = pendingIssue(issues, mark, begun, first, next.value);
  if (unsure) throw new Error(unsure);
  return issue?.url ?? null;
};

// Why a program in `project` could open no issue of its own, null for no reason.
export const reportsNowhere = async (project) => homeless(await addressOf(project), project);

const PARTS = `query($url: URI!) { resource(url: $url) { ... on Issue { subIssues(first: 100) { nodes { url body viewerDidAuthor state stateReason } } } } }`;
// Fails where the history of the milestones would stop the run (`historyOf` in told.mjs), but for the builds that T3 knows. `own`: what runs said on the
// issue of the program.
const checkHistory = async (project, id, issue, { env, verify, own, projects, branch }) => {
  const stored = await storeOf(project, RECORDS);
  const recordOf = (url) => stored.get(recordsKey(url));
  const { resource } = (await read("gh", ["api", "graphql", "-f", `query=${PARTS}`, "-f", `url=${issue}`], { cwd: project, env })).data;
  const parts = [];
  for (const part of resource?.subIssues?.nodes.filter(Boolean) ?? []) parts.push({ ...part, made: await markOf(part.url, part, recordOf(part.url), verify) });
  for (const milestone of sequenceOf(milestonesIn(id, parts), issue, { started: begunIn(id, own) })) {
    if (milestone.state !== "CLOSED") break;
    const comments = await nodesOf(env, project, COMMENTS, ["-f", `url=${milestone.url}`], (data) => data.resource?.comments);
    const { heads } = closureOf(id, milestone, (await accountOf(milestone.url, comments, recordOf(milestone.url), verify)).own);
    for (const { repo, head } of heads) {
      const { path, base, tip } = projects[repo] ?? {};
      const holds = async (ref) => !!ref && !!await resolve(path, head) && isAncestor(path, head, ref);
      if (!await holds(tip) || !await holds(base)) throw new Error(`${repo}: ${head} must be reachable on both ${branch} and origin/${branch}`);
    }
  }
};

// The issue, the repositories with the commit each goes on from (`selectProjects`), and their starting records. `identity`:
// the key of the settings, null for none.
export const goesOnFrom = async (project, id, { base, goal, issue, identity } = {}) => {
  const branch = `program/${id}`;
  const env = { ...process.env, GH_REPO: await ghRepoOf(project) };
  const verify = identity && verifier(identity);
  // A run can stop after it pinned its name and starting commit, before it wrote the first record.
  const store = await storeOf(project, `${branch}/`);
  const kept = (key) => store.get(`${branch}/${key}`);
  const url = await issueOf(project, id, env, issue, kept("issue"), verify);
  if (url && (await read("gh", ["api", "graphql", "-f", `query=${ISSUE}`, "-f", `url=${url}`], { cwd: project, env })).data.resource?.state === "CLOSED")
    throw new Error(`Somebody closed ${url}, which ends the program. Open it again`);
  // An issue that a run would open has no records yet.
  const { own, claimed } = url === null ? { own: [], claimed: [] } : await accountOf(url, await nodesOf(env, project, COMMENTS, ["-f", `url=${url}`], (data) => {
    if (!data.resource?.comments) throw new Error(`No issue at ${url}`);
    return data.resource.comments;
  }), (await storeOf(project, recordsKey(url))).get(recordsKey(url)), verify);
  const records = startsOf(branch, url, own, claimed);
  const { projects } = await selectProjects(project, branch, records, base, { goal: goal ?? kept("name")?.file, start: kept("name")?.start });
  if (url) await checkHistory(project, id, url, { env, verify, own, projects, branch });
  // Another run of the program can wait for a person, and its issue tells it from the run of another program with that id.
  for (const status of ["running", "waiting", "paused"])
    for (const { runId } of (await read("t3", ["workflow", "list", "--status", status, "--tag", tagOf(id), "--json"], { cwd: project })).filter((r) => r.workflow === "program" && !r.retired)) {
      const { input } = (await read("t3", ["workflow", "show", runId, "--json"], { cwd: project })).run;
      if (!url || !input?.issue || sameIssue(input.issue, url))
        throw new Error(`The program ${id} is still under way: the run ${runId} is ${status}${status === "paused" ? `. Resume it with t3 workflow resume ${runId}` : ""}`);
    }
  // The program works on its branch in a worktree of its own, and Git gives a branch to one worktree alone.
  for (const { path } of Object.values(projects)) {
    const folder = t3Path("worktrees", basename(await realpath(path)));
    const own = join(await realpath(folder).catch(() => folder), branch.replace("/", "-"));
    const held = await heldFrom(path, branch, own);
    if (held) throw new Error(`${held.why}. ${held.advice}`);
    if (!(await worktreesIn(path)).some((entry) => entry.path === own)) continue;
    if (!await stat(own).catch(optional)) throw new Error(`Missing worktree ${own}. Put it back there. ${gone(path, own)}`);
    if (!await bearsMark((await git(own, ["rev-parse", "--absolute-git-dir"])).replace(/\n$/, ""), own, branch))
      throw new Error(`${own} was not created by ${branch}. Put that worktree back, or save your work and free the directory and the branch ${branch}`);
    const status = await statusIn(own), { branch: on } = stateOf(status, own);
    if (on === branch) {
      const work = changedIn(status).filter((one) => !movedAlone(one));
      if (work.length) throw new Error(`Expected a clean ${branch} in ${own}, found ${work.length} uncommitted paths. Move your work away`);
    } else if (!/^(?:milestone|epic)\//.test(on)) throw new Error(`Unexpected branch ${on} in ${own}. Switch back to ${branch}`);
  }
  return { issue: url, projects, records };
};
