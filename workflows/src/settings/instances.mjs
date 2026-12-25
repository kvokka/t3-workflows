// The provider instances of T3 that the roles run on. T3 keeps them in its own settings and has one of each client from
// the start, which its settings name only when someone changed it.
import { readFile } from "node:fs/promises";
import { t3Path } from "../engine/files.mjs";
import { CLIENTS } from "./roles.mjs";

const known = async () => {
  const file = t3Path("userdata/settings.json");
  const source = await readFile(file, "utf8").catch((cause) => {
    if (cause.code !== "ENOENT") throw cause;
    return "{}";
  });
  try {
    return JSON.parse(source).providerInstances ?? {};
  } catch (cause) {
    throw new Error(`Cannot read the provider instances of T3 in ${file}: ${cause.message}`, { cause });
  }
};

// Refuses an instance that no session can start on. Only the clients that `roles` use count.
export const checkInstances = async (instances, roles) => {
  const own = await known();
  const errors = [];
  for (const client of new Set(roles.map((role) => role.client))) {
    const id = instances[client];
    const builtIn = CLIENTS[client].instance; // also T3's name for the kind of client
    const { driver = builtIn, enabled = true } = own[id] ?? {};
    const fitting = [...new Set([builtIn, ...Object.keys(own).filter((name) => own[name].driver === builtIn)])];
    if (id !== builtIn && !Object.hasOwn(own, id))
      errors.push(`instances.${client}: T3 has no provider instance ${id}. For this client it has ${fitting.join(", ")}`);
    else if (driver !== builtIn) errors.push(`instances.${client}: ${id} runs ${driver}, not ${client}. Choose one of ${fitting.join(", ")}`);
    else if (!enabled) errors.push(`instances.${client}: ${id} is turned off in T3`);
  }
  if (errors.length) throw new Error(`Settings: ${errors.join("; ")}.`);
};
