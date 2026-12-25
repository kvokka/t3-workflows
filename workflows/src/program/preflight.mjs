// Where a run that goes on with a program would start, for a person who asks before the start. `resume.mjs` decides it in
// the run. This is the same choice for bin/check-project.mjs, which has none of T3's globals. It counts the same records
// (src/github/proven.mjs) and refuses with the same words. It fetches commits that origin has and this clone lacks. It
// moves no ref and writes nothing on GitHub or in T3's store.
import { verifier } from "../github/keys.mjs";
import {
  accountOf, beginningAt, claiming, createdText, CREATION, editedSince, issueMade, markOf, pendingIssue, RECORDS, recordsKey,
} from "../github/proven.mjs";
import { ghRepoOf } from "../project/platform.mjs";
import { call, lastLine } from "../project/programs.mjs";
import { selectProjects, startsOf } from "./bases.mjs";

export { programId } from "./bases.mjs";

const read = async (file, args, options) => {
  const { code, stdout, stderr } = await call(file, args, options);
  if (code !== 0) throw new Error(code === "ENOENT" ? `${file} is not on PATH` : `${file} ${args.slice(0, 2).join(" ")}: ${lastLine(stderr || stdout) || code}`);
  return JSON.parse(stdout);
};
// Every page of a connection of GitHub, whose place in an answer `of` names.
const nodesOf = async (env, cwd, query, variables, of) => (await read("gh", ["api", "graphql", "--paginate", "--slurp", "-f", `query=${query}`, ...variables], { cwd, env }))
  .flatMap(({ data }) => (of(data) ?? { nodes: [] }).nodes);

const ISSUES = `query($owner: String!, $name: String!, $endCursor: String) { repository(owner: $owner, name: $name) {
  issues(first: 100, after: $endCursor, orderBy: {field: CREATED_AT, direction: DESC}) {
    nodes { url body viewerDidAuthor lastEditedAt } pageInfo { hasNextPage endCursor } } } }`;
const ADDRESS = "query($url: URI!) { resource(url: $url) { ... on Issue { url } } }";
const COMMENTS = `query($url: URI!, $endCursor: String) { resource(url: $url) { ... on Issue {
  comments(first: 100, after: $endCursor) { nodes { body viewerDidAuthor lastEditedAt } pageInfo { hasNextPage endCursor } } } } }`;

// What the store of T3 has under the keys that begin with `prefix`, by key.
const storeOf = async (cwd, prefix) => new Map((await read("t3", ["workflow", "store", "list", prefix, "--json"], { cwd })).map(({ key, value }) => [key, value]));

// The issue of the program: the one given, the one this T3 keeps for it, or the one a run made for it, by the rule of the
// run (`lookForIssue` in src/github/issues.mjs). A program that was given an issue left no marker in its text.
const issueOf = async (project, id, env, given, kept, verify) => {
  const repository = env.GH_REPO.split("/").slice(-2).join("/");
  const [, own] = /^https?:\/\/[^/]+\/([^/]+\/[^/]+)\/issues\/\d+$/.exec(given ?? "") ?? [];
  if (given && own?.toLowerCase() !== repository.toLowerCase()) throw new Error(`${given} is no issue of ${repository}, the origin of ${project}`);
  if (given && kept && given.toLowerCase() !== kept.toLowerCase()) throw new Error(`the program ${id} reports to ${kept}. A run can't switch its history to ${given}`);
  if (kept) return kept;
  if (given) {
    // GitHub takes an address in any case. The records are under its own.
    const { data } = await read("gh", ["api", "graphql", "-f", `query=${ADDRESS}`, "-f", `url=${given}`], { cwd: project, env });
    if (!data.resource?.url) throw new Error(`no issue at ${given}`);
    return data.resource.url;
  }
  const mark = `<!-- t3 program ${id} -->`;
  const stored = await storeOf(project, RECORDS);
  const known = issueMade(stored, env.GH_REPO, mark);
  if (known) return known;
  const issues = await nodesOf(env, project, ISSUES, ["-F", "owner={owner}", "-F", "name={repo}"], (data) => data.repository?.issues);
  const markIn = (issue) => markOf(issue.url, issue, stored.get(recordsKey(issue.url)), verify);
  for (const issue of claiming(issues, mark)) if (await markIn(issue) === mark) return issue.url;
  const at = beginningAt(env.GH_REPO, mark);
  const begun = (await storeOf(project, at)).get(at);
  const first = new Map();
  for (const issue of editedSince(issues, begun)) first.set(issue.url, await markIn(issue) ? ""
    : createdText((await read("gh", ["api", "graphql", "-f", `query=${CREATION}`, "-f", `url=${issue.url}`], { cwd: project, env })).data.resource));
  const { issue, unsure } = pendingIssue(issues, mark, begun, first);
  if (unsure) throw new Error(unsure);
  if (!issue) throw new Error(`no issue in ${repository} names the program ${id} as its own. Give the address of its issue with --issue`);
  return issue.url;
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
  const url = await issueOf(project, id, env, issue, kept("issue")?.url, verify);
  const comments = await nodesOf(env, project, COMMENTS, ["-f", `url=${url}`], (data) => {
    if (!data.resource?.comments) throw new Error(`no issue at ${url}`);
    return data.resource.comments;
  });
  const { own, claimed } = await accountOf(url, comments, (await storeOf(project, recordsKey(url))).get(recordsKey(url)), verify);
  const records = startsOf(branch, url, own, claimed);
  const { projects } = await selectProjects(project, branch, records, base, { goal: goal ?? kept("name")?.file, start: kept("name")?.start });
  return { issue: url, projects, records };
};
