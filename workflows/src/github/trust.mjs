// Whose text on GitHub reaches an agent and who may give a command: the trusted users of the project, by the standard
// of Engineering Principles. The list comes from the default branch, or a pull request could add its author.
import { tryPromise } from "../engine/step.mjs";
import { LIST, namesIn, personalNames } from "../settings/trusted-users.mjs";
import { json } from "./gh.mjs";

const QUERY = `query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) {
  object(expression: "HEAD:engineering/${LIST}") { ... on Blob { text isTruncated } } } }`;

// The person who runs the workflows trusts the people of their own list in every project. A project's list takes the
// place of that one, also when it is empty. Without either list nobody is trusted.
// `trusted(login)` for the repository that is the origin of `cwd`.
export const trustedIn = (cwd) => Effect.gen(function* () {
  const { data } = yield* json(cwd, "api", "graphql", "-f", `query=${QUERY}`, "-F", "owner={owner}", "-F", "name={repo}");
  if (!data?.repository) return yield* Effect.fail(new Error(`GitHub shows no repository for ${cwd}`));
  const own = data.repository.object;
  if (own?.isTruncated) return yield* Effect.fail(new Error(`engineering/${LIST} of ${cwd} is too long to read`));
  const names = yield* tryPromise(async () => own ? namesIn(own.text, `engineering/${LIST} of ${cwd}`) : await personalNames() ?? []);
  const known = new Set(names.map((name) => name.toLowerCase()));
  return (login) => typeof login === "string" && known.has(login.toLowerCase());
});

// Everyone who changed a text: GitHub keeps each edit. The fields of a query that `strangerIn` reads.
export const HISTORY = "author { login } editor { login } lastEditedAt userContentEdits(first: 100) { nodes { editor { login } } pageInfo { hasNextPage } }";
export const RENAMES = `timelineItems(itemTypes: RENAMED_TITLE_EVENT, first: 100) {
  nodes { ... on RenamedTitleEvent { actor { login } } } pageInfo { hasNextPage } }`;

// Who of those that wrote a text is not trusted; null when all are. A sentence stays when a trusted person edits around it
// later, so the last editor alone says nothing. What GitHub does not show in full counts as a stranger's.
const UNKNOWN = "somebody GitHub does not name";
export const writersOf = ({ author, editor, lastEditedAt, userContentEdits: edits, timelineItems: renames }) => {
  const people = [author, ...(edits?.nodes ?? []).map((edit) => edit?.editor), ...(renames?.nodes ?? []).map((event) => event?.actor)];
  if (lastEditedAt) people.push(editor);
  return [...new Set(people.map((who) => who?.login))];
};
export const strangerIn = (trusted, text) => {
  const { lastEditedAt, userContentEdits: edits, timelineItems: renames } = text;
  const people = writersOf(text);
  const stranger = people.findIndex((who) => !trusted(who));
  if (stranger >= 0) return people[stranger] ?? UNKNOWN;
  const shown = (!lastEditedAt || edits?.nodes.length) && !edits?.pageInfo.hasNextPage && !renames?.pageInfo.hasNextPage;
  return shown ? null : UNKNOWN;
};
