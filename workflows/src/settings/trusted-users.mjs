// The list of trusted users, by the standard of Engineering Principles: a project's own, or that of the person who runs
// the workflows.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { parse } from "smol-toml";
import { configHome } from "./file.mjs";

export const LIST = "trusted-users.toml";

export const namesIn = (source, where) => {
  let list;
  try {
    list = parse(source);
  } catch (cause) {
    throw new Error(`${where} does not parse: ${cause.message.split("\n")[0]}`, { cause });
  }
  const { github = [], ...others } = list;
  // A misspelt key would otherwise read as a list that trusts nobody.
  if (Object.keys(others).length) throw new Error(`${where}: unknown key ${Object.keys(others).join(", ")}. The only key is github`);
  if (!Array.isArray(github) || github.some((name) => typeof name !== "string")) throw new Error(`${where}: github must be a list of usernames`);
  return github;
};

// Null without a file.
export const personalNames = async () => {
  const file = join(configHome(), "engineering-principles", LIST);
  const source = await readFile(file, "utf8").catch((cause) => { if (cause.code !== "ENOENT") throw cause; });
  return source === undefined ? null : namesIn(source, file);
};
