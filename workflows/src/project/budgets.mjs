// The budgets of time a project sets in `[env]` of its mise.toml, by the standard of Engineering Principles. The file is
// read as data, as the plugin does, so that a run needs no mise. A run keeps the values, so they are those of a commit.
import { parse } from "smol-toml";
import { textAt } from "../git/read.mjs";

const BUDGETS = { ci: ["CI_BUDGET_SECONDS", 300], test: ["TEST_BUDGET_SECONDS", 20] };

// Of a project that sets none.
export const DEFAULTS = Object.fromEntries(Object.entries(BUDGETS).map(([key, [, seconds]]) => [key, seconds]));

export const budgetsIn = async (cwd, commit) => budgetsFrom(await textAt(cwd, commit, "mise.toml"), cwd);
// `source`: the text of that file, if there is one.
export const budgetsFrom = (source = "", cwd) => {
  let env;
  try {
    ({ env = {} } = parse(source));
  } catch (cause) {
    throw new Error(`${cwd}/mise.toml does not parse: ${cause.message.split("\n")[0]}`, { cause });
  }
  const tables = [env].flat();
  return Object.fromEntries(Object.entries(BUDGETS).map(([key, [name, seconds]]) => {
    let value = process.env[name];
    for (const table of tables) {
      const set = table[name];
      if (set === undefined) continue;
      // As in mise, a default fills a variable that is unset or empty. Any other table is a value nobody can use here.
      if (set.default === undefined) value = set;
      else if (value === undefined || value === "") value = set.default;
    }
    if (value === undefined || value === "") return [key, seconds];
    const budget = typeof value !== "object" && /^\d+$/.test(value) ? Number(value) : 0;
    if (!Number.isSafeInteger(budget) || budget < 1)
      throw new Error(`${name} must be a positive whole number of seconds, not ${JSON.stringify(value)}. Correct it in ${cwd}/mise.toml or in the environment of the server`);
    return [key, budget];
  }));
};
