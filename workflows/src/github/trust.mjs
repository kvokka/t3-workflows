// Whose text on GitHub reaches an agent and who may give a command: the trusted users of the project, by the standard
// of Engineering Principles. The list comes from the default branch, or a pull request could add its author.
import { tryPromise } from "../engine/step.mjs";
import { LIST, namesIn, personalNames } from "../settings/trusted-users.mjs";
import { json } from "./gh.mjs";

const QUERY = `query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) {
  object(expression: "HEAD:engineering/${LIST}") { ... on Blob { text isTruncated } } } }`;

// The person who runs the workflows trusts the people of their own list in every project. A project's list takes the
// place of that one, also when it is empty. Without either list nobody is trusted.
// `trusted(login)` for the repository of `cwd`.
export const trustedIn = (cwd) => Effect.gen(function* () {
  const { data } = yield* json(cwd, "api", "graphql", "-f", `query=${QUERY}`, "-F", "owner={owner}", "-F", "name={repo}");
  if (!data?.repository) return yield* Effect.fail(new Error(`GitHub shows no repository for ${cwd}`));
  const own = data.repository.object;
  if (own?.isTruncated) return yield* Effect.fail(new Error(`engineering/${LIST} of ${cwd} is too long to read`));
  const names = yield* tryPromise(async () => own ? namesIn(own.text, `engineering/${LIST} of ${cwd}`) : await personalNames() ?? []);
  const known = new Set(names.map((name) => name.toLowerCase()));
  return (login) => typeof login === "string" && known.has(login.toLowerCase());
});

// A text is a trusted person's when they wrote it and no one else edited it since.
export const wroteAlone = (trusted, { author, editor, lastEditedAt }) =>
  trusted(author?.login) && (!lastEditedAt || trusted(editor?.login));
