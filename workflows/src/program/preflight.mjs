// Where a run that goes on with a program would start, for a person who asks before the start. `resume.mjs` decides it in
// the run. This is the same choice for bin/check-project.mjs, which has none of T3's globals. It fetches commits that
// origin has and this clone lacks. It moves no ref and writes nothing on GitHub or in T3's store.
import { markerLine } from "../github/markers.mjs";
import { ghRepoOf } from "../project/platform.mjs";
import { call, lastLine } from "../project/programs.mjs";
import { basesFrom, selectProjects } from "./bases.mjs";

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
    nodes { url body viewerDidAuthor } pageInfo { hasNextPage endCursor } } } }`;
const COMMENTS = `query($url: URI!, $endCursor: String) { resource(url: $url) { ... on Issue {
  comments(first: 100, after: $endCursor) { nodes { body viewerDidAuthor lastEditedAt } pageInfo { hasNextPage endCursor } } } } }`;

// The issue of the program: the one given, the one this T3 keeps for it, or the one that carries its marker. A program
// that was given an issue left no marker in its text.
const issueOf = async (project, id, env, given, kept) => {
  const repository = env.GH_REPO.split("/").slice(-2).join("/");
  const [, own] = /^https?:\/\/[^/]+\/([^/]+\/[^/]+)\/issues\/\d+$/.exec(given ?? "") ?? [];
  if (given && own?.toLowerCase() !== repository.toLowerCase()) throw new Error(`${given} is no issue of ${repository}, the origin of ${project}`);
  if (given && kept && given !== kept) throw new Error(`the program ${id} reports to ${kept}. A run can't switch its history to ${given}`);
  if (given ?? kept) return given ?? kept;
  const issues = await nodesOf(env, project, ISSUES, ["-F", "owner={owner}", "-F", "name={repo}"], (data) => data.repository?.issues);
  const found = issues.find(({ body, viewerDidAuthor }) => viewerDidAuthor && markerLine(body) === `<!-- t3 program ${id} -->`);
  if (!found) throw new Error(`no issue in ${repository} names the program ${id} as its own. Give the address of its issue with --issue`);
  return found.url;
};

// The issue, the repositories with the commit each goes on from (`selectProjects`), and which of them have a starting
// record. The records are as GitHub shows them. The run counts only those that it can prove.
export const goesOnFrom = async (project, id, { base, goal, issue } = {}) => {
  const branch = `program/${id}`;
  const env = { ...process.env, GH_REPO: await ghRepoOf(project) };
  // A run can stop after it pinned its name and starting commit, before it wrote the first record.
  const store = await read("t3", ["workflow", "store", "list", `${branch}/`, "--json"], { cwd: project });
  const kept = (key) => store.find((entry) => entry.key === `${branch}/${key}`)?.value;
  const url = await issueOf(project, id, env, issue, kept("issue")?.url);
  const comments = await nodesOf(env, project, COMMENTS, ["-f", `url=${url}`], (data) => {
    if (!data.resource?.comments) throw new Error(`no issue at ${url}`);
    return data.resource.comments;
  });
  const records = basesFrom(branch, comments.filter((c) => c.viewerDidAuthor && !c.lastEditedAt).map(({ body }) => body));
  const { projects } = await selectProjects(project, branch, records, base, { goal: goal ?? kept("name")?.file, start: kept("name")?.start });
  return { issue: url, projects, records };
};
