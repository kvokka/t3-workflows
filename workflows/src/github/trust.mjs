// Whose text on GitHub reaches an agent and who may give a command: the trusted users of the project, by the standard
// of Engineering Principles. The list comes from the default branch, or a pull request could add its author.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { parse } from "smol-toml";
import { tryPromise } from "../engine/step.mjs";
import { configHome } from "../settings/file.mjs";
import { json } from "./gh.mjs";

const LIST = "trusted-users.toml";
const QUERY = `query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) {
  object(expression: "HEAD:engineering/${LIST}") { ... on Blob { text isTruncated } } } }`;

const namesIn = (source, where) => {
  let list;
  try {
    ({ github: list = [] } = parse(source));
  } catch (cause) {
    throw new Error(`${where} does not parse: ${cause.message.split("\n")[0]}`, { cause });
  }
  if (!Array.isArray(list) || list.some((name) => typeof name !== "string")) throw new Error(`${where}: github must be a list of usernames`);
  return list;
};
// The person who runs the workflows trusts these people in every project. A project's own list takes the place of this
// one, also when it is empty. Without either list nobody is trusted.
const personal = async () => {
  const file = join(configHome(), "engineering-principles", LIST);
  const source = await readFile(file, "utf8").catch((cause) => { if (cause.code !== "ENOENT") throw cause; });
  return source === undefined ? [] : namesIn(source, file);
};

// `trusted(login)` for the repository of `cwd`.
export const trustedIn = (cwd) => Effect.gen(function* () {
  const { data } = yield* json(cwd, "api", "graphql", "-f", `query=${QUERY}`, "-F", "owner={owner}", "-F", "name={repo}");
  if (!data?.repository) return yield* Effect.fail(new Error(`GitHub shows no repository for ${cwd}`));
  const own = data.repository.object;
  if (own?.isTruncated) return yield* Effect.fail(new Error(`engineering/${LIST} of ${cwd} is too long to read`));
  const names = yield* tryPromise(async () => own ? namesIn(own.text, `engineering/${LIST} of ${cwd}`) : personal());
  const known = new Set(names.map((name) => name.toLowerCase()));
  return (login) => typeof login === "string" && known.has(login.toLowerCase());
});

// A text is a trusted person's when they wrote it and no one else edited it since.
export const wroteAlone = (trusted, { author, editor, lastEditedAt }) =>
  trusted(author?.login) && (!lastEditedAt || trusted(editor?.login));
