// The client profiles that the sessions of a run work in, and Engineering Principles in each. A provider instance of T3
// can start its client from another program, with another home and other plugins. So every instance is asked itself, with
// the program, environment and arguments that T3 gives its sessions (T3 Code 0.1.17: ClaudeDriver.ts, CodexDriver.ts,
// ClaudeAdapter.ts and instanceEnvironment.ts of its server).
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { t3Path } from "../engine/files.mjs";
import { optional } from "../git/read.mjs";
import { call, lastLine, unusable } from "./programs.mjs";

const table = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
const expand = (value) => value === "~" ? homedir() : /^~[/\\]/.test(value) ? join(homedir(), value.slice(2)) : value;

// What T3's settings say of its instances. One it brings along has no entry until somebody changes it.
export const instanceSettings = async () => {
  const file = t3Path("userdata/settings.json");
  const source = await readFile(file, "utf8").catch(optional) ?? "{}";
  try {
    return JSON.parse(source).providerInstances ?? {};
  } catch (cause) {
    throw new Error(`Cannot read the provider instances of T3 in ${file}: ${cause.message}`, { cause });
  }
};

// The words of a command line, quoted as T3 takes them.
const words = (line) => [...line.matchAll(/(?:\\[\s'"]|"(?:\\["\\$`]|[^"])*"|'[^']*'|[^\s'"])+/g)].map(([word]) =>
  word.replace(/\\([\s'"])|"((?:\\["\\$`]|[^"])*)"|'([^']*)'/g, (_, plain, double, single) =>
    plain ?? double?.replace(/\\(["\\$`])/g, "$1") ?? single));
// The arguments of a session that turn plugins of Claude Code on or off.
const pluginArgs = (line) => {
  const all = words(line);
  const settings = [];
  const folders = [];
  for (const [i, word] of all.entries()) {
    const [, name, own] = /^--(settings|plugin-dir)(?:=([^]*))?$/.exec(word) ?? [];
    const value = own ?? all[i + 1];
    if (!name || !value?.trim() || (own === undefined && value.startsWith("--"))) continue;
    if (name === "settings") settings.splice(0, 1, `--settings=${expand(value.trim())}`);
    else folders.push(`--plugin-dir=${expand(value)}`);
  }
  return [...settings, ...folders];
};

// `home`: the variable that names a client's home. `start`: how T3 starts it with the settings of an instance, over the
// environment `env`. `quick`: what keeps `plugin list` to the plugins of the machine. In a new home Codex first loads the
// whole catalog of OpenAI for it, which took up to four minutes. `listed`: the answer, as the id, the state and the folder
// of each plugin.
// shortcut: the launch arguments of a Codex instance are left out, until one turns a plugin on or off there.
const CLIENTS = {
  claude: {
    home: "CLAUDE_CONFIG_DIR",
    quick: [],
    start: (config) => ({ home: config("homePath"), args: pluginArgs(config("launchArgs")) }),
    listed: (plugins) => plugins.map(({ id, enabled, installPath }) => ({ id, enabled, root: installPath })),
  },
  codex: {
    home: "CODEX_HOME",
    quick: ["--disable", "remote_plugin"],
    // The shadow home of an instance holds its sign-in and links to everything else. T3 names one for a Codex that it
    // installed itself, except for the instance it brings along.
    start: (config, env, instance) => {
      const managed = config("setupMode") === "managed";
      const shadow = config("shadowHomePath") || (managed && instance !== "codex" && t3Path("userdata/providers/codex", instance, "shadow"));
      return { home: shadow || config("homePath") || (managed ? "~/.codex" : env.CODEX_HOME?.trim()), args: [] };
    },
    listed: ({ installed }) => installed.map(({ pluginId, enabled, source }) => ({ id: pluginId, enabled, root: source?.path })),
  },
};
// The Codex that T3 installed itself, for an instance without another one on PATH.
const managedCodex = async () => {
  const source = await readFile(t3Path("tools/codex/active.json"), "utf8").catch(optional);
  return source && t3Path("tools/codex", JSON.parse(source).version, "bin/codex");
};
// What the client of a `profile` (`profileOf`) gives to `ask(program)`: an answer with a `code`, as of `call`.
export const askClient = async ({ file, managed }, ask) => {
  const answer = await ask(file);
  const other = answer.code === "ENOENT" && managed && await managedCodex();
  return other ? ask(other) : answer;
};

// How to ask the client of an instance. T3 hands a session the environment of its instance. A value that is kept as a
// secret is not in the settings, and an inherited one of that name must not stand in for it.
export const profileOf = (client, instance, own = {}) => {
  const settings = table(own.config) ? own.config : {};
  const config = (key) => typeof settings[key] === "string" ? settings[key].trim() : "";
  const env = { ...process.env };
  const given = [];
  for (const { name, value, sensitive, valueRedacted, secret } of Array.isArray(own.environment) ? own.environment : []) {
    if (sensitive || valueRedacted || secret || typeof value !== "string") delete env[name];
    else {
      env[name] = Object.values(CLIENTS).some(({ home }) => home === name) ? expand(value) : value;
      given.push(env[name]);
    }
  }
  // Where the installers of the clients put them.
  const local = join(env.HOME ?? homedir(), ".local/bin");
  if (env.PATH !== undefined && !env.PATH.split(delimiter).includes(local)) env.PATH += delimiter + local;
  const { home, args } = CLIENTS[client].start(config, env, instance);
  if (home) env[CLIENTS[client].home] = resolve(expand(home));
  // Settings given as JSON can hold a key too.
  const hidden = [...given, ...args.filter((arg) => arg.startsWith("--settings={")).map((arg) => arg.slice("--settings=".length))];
  return { file: expand(config("binaryPath") || (typeof own.binaryPath === "string" && own.binaryPath.trim()) || client),
    args, env, hidden: hidden.filter((value) => value.trim()).sort((a, b) => b.length - a.length), managed: config("setupMode") === "managed" };
};

// The plugin, whatever the marketplace it came from.
const isPrinciples = (id) => Boolean(id?.startsWith("engineering-principles@"));
// The plugin as a session of the instance in `cwd` has it, since a project can turn a plugin off: its `id` and the folder
// `root`. Null where it has none. A client that does not answer says nothing about its plugins, so that is an error.
export const pluginIn = async (client, instance, cwd, instances) => {
  const profile = profileOf(client, instance, instances[instance]);
  const { file, args, env, hidden } = profile;
  const answer = await askClient(profile, (program) => call(program, [...args, "plugin", "list", "--json", ...CLIENTS[client].quick], { cwd, env }));
  if (answer.code === "ENOENT") return null;
  // Nothing the settings gave the client may show in what it says.
  const shown = (text) => hidden.reduce((all, value) => all.replaceAll(value, "[withheld]"), text);
  const failed = async (why) => {
    throw await unusable(client, `on the instance ${instance} does not say which plugins it has: ${why}`, { file, env });
  };
  if (answer.code !== 0) await failed(lastLine(shown(answer.stderr || answer.stdout)) || String(answer.code));
  let plugins;
  try {
    plugins = CLIENTS[client].listed(JSON.parse(answer.stdout));
  } catch {
    await failed("`plugin list --json` gave another answer than expected");
  }
  const found = plugins.find(({ id, enabled }) => isPrinciples(id) && enabled);
  if (found && !found.root) await failed("it names no folder for Engineering Principles");
  return found ? { id: found.id, root: found.root } : null;
};
