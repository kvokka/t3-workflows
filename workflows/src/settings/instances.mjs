// The provider instances of T3 that the roles run on. T3 keeps them in its own settings and has one of each client from
// the start, which its settings name only when someone changed it.
import { readFile } from "node:fs/promises";
import { t3Path } from "../engine/files.mjs";
import { catalogOf, modelNamed, offer } from "./catalog.mjs";
import { CLIENTS } from "./roles.mjs";

// Every instance by its id: the kind of client it runs (`driver`), whether T3 has it turned on, and what its settings
// give that client (`config`). Its environment can hold secrets and stays out.
export const instancesOf = async () => {
  const file = t3Path("userdata/settings.json");
  const source = await readFile(file, "utf8").catch((cause) => {
    if (cause.code !== "ENOENT") throw cause;
    return "{}";
  });
  let own;
  try {
    own = JSON.parse(source).providerInstances ?? {};
  } catch (cause) {
    throw new Error(`Cannot read the provider instances of T3 in ${file}: ${cause.message}`, { cause });
  }
  const builtIn = Object.fromEntries(Object.values(CLIENTS).map(({ instance }) => [instance, { driver: instance }]));
  return Object.fromEntries(Object.entries({ ...builtIn, ...own }).map(([id, { driver = id, enabled, config }]) =>
    [id, { driver, enabled: enabled !== false && config?.enabled !== false, config: config ?? {} }]));
};

// Why no session of `client` can start on the instance `id`, as far as the settings of T3 say.
const unusable = (client, id, all) => {
  const { instance: driver } = CLIENTS[client];
  const fitting = Object.keys(all).filter((name) => all[name].driver === driver).join(", ");
  if (!Object.hasOwn(all, id)) return `T3 has no provider instance ${id}. For this client it has ${fitting}`;
  if (all[id].driver !== driver) return `${id} runs ${all[id].driver}, not ${client}. Choose one of ${fitting}`;
  return all[id].enabled ? null : `${id} is turned off in T3`;
};
// The same as far as T3 found out about its client. A check that failed for another reason says nothing of either.
const RECHECK = "then refresh the instance in T3 under Settings → Providers";
const withCause = (error, { message }) => message ? `${error}. T3 said: ${message.replace(/\.$/, "")}` : error;
const missing = (client, id, { installed, auth, message, checkedAt }) => {
  if (!installed) return withCause(`at ${checkedAt} T3 did not find the program of ${client} for ${id}. Install it, ${RECHECK}`, { message });
  if (auth?.status === "unauthenticated") return withCause(`at ${checkedAt} ${id} was not signed in. Sign in, ${RECHECK}`, { message });
  return null;
};
const notOffered = (key, id, catalog, { client, model: name, effort }) => {
  const model = modelNamed(client, catalog, name);
  if (!model) {
    const error = `${key}.model: ${id} has no model ${name}. ${offer(catalog)}`;
    return [catalog.status === "error" ? withCause(error, catalog) : error];
  }
  if (!model.efforts || model.efforts.includes(effort)) return [];
  return [`${key}.effort: ${model.slug} on ${id} ` + (model.efforts.length ? `takes ${model.efforts.join(", ")}, not ${effort}` : "takes no effort. Choose another model")];
};

// Refuses what no session can start with: an instance that is missing, turned off, signed out or without its client, and
// a model or an effort that its instance does not offer. `roles` holds the roles to check by their names, and
// `planReviewers` the whole role of each reviewer that a run's input names. Instances that none of them uses do not count.
export const checkInstances = async (instances, roles, planReviewers = []) => {
  const chosen = [
    ...Object.entries(roles).map(([name, role]) => [`roles.${name}`, role]),
    ...planReviewers.map((role, i) => [`planReviewers[${i}]`, role]),
  ];
  if (!chosen.length) return;
  const all = await instancesOf();
  const clients = [...new Set(chosen.map(([, { client }]) => client))];
  const checked = await Promise.all(clients.map(async (client) => {
    const id = instances[client];
    let catalog;
    const error = unusable(client, id, all) ?? await catalogOf(client, id, all[id])
      .then((known) => missing(client, id, catalog = known), (cause) => cause.message);
    if (error) return [`instances.${client}: ${error}`];
    return chosen.filter(([, role]) => role.client === client).flatMap(([key, role]) => notOffered(key, id, catalog, role));
  }));
  const errors = checked.flat();
  if (errors.length) throw new Error(`Settings: ${errors.join("; ")}.`);
};
