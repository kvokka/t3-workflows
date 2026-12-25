// What a provider instance offers. T3 looks at each client when its server starts and again later, and keeps what it
// found in `caches/<instance>.json`: its own `ServerProvider`, as of T3 Code 0.1.17.
import { readFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { t3Path } from "../engine/files.mjs";
import { CLIENTS } from "./roles.mjs";

// A server that has just started writes the file after its first look, within seconds. In ms; a test sets fewer.
export const patience = { look: 250, wait: 15_000 };

// What T3 found, or null while it has not looked at the instance as its settings have it now. T3 also keeps what it says
// of an instance that is turned off or not looked at yet: neither is a finding.
const found = async (file, id, driver) => {
  const source = await readFile(file, "utf8").catch((cause) => {
    if (cause.code !== "ENOENT") throw new Error(`Cannot read what T3 found out about ${id} in ${file}: ${cause.code}`, { cause });
  });
  if (source === undefined) return null;
  let said;
  try {
    said = JSON.parse(source);
  } catch (cause) {
    throw new Error(`Cannot read what T3 found out about ${id} in ${file}: ${cause.message}`, { cause });
  }
  if (said?.instanceId !== id || said.driver !== driver || said.enabled !== true) return null;
  if (!said.installed && said.status !== "error") return null;
  if (!Array.isArray(said.models)) throw new Error(`${file} lists no models. These workflows know the file as T3 Code 0.1.17 writes it`);
  return said;
};

// The efforts a model takes, null for any. For a model of the person's own that its settings describe no options for, T3
// passes on these efforts of Claude (its `CLAUDE_EFFORT_LEVELS`) and any effort of Codex.
const UNDESCRIBED = { claude: ["low", "medium", "high", "xhigh", "max"], codex: null };
const effortsOf = (client, { isCustom, capabilities }) => {
  const options = capabilities?.optionDescriptors ?? [];
  if (isCustom && !options.length) return UNDESCRIBED[client];
  return options.find(({ id }) => id === CLIENTS[client].option)?.options?.map(({ id }) => id) ?? [];
};

// The catalog of the instance `id`, whose `driver` and `config` T3's settings give: whether its client is there and
// signed in, and its models. The person's own models come from the settings, as in T3: the file can still list one that
// is gone, or lack a new one.
export const catalogOf = async (client, id, { driver, config }) => {
  const file = t3Path("caches", `${id}.json`);
  const end = Date.now() + patience.wait;
  let said;
  while (!(said = await found(file, id, driver))) {
    if (Date.now() >= end)
      throw new Error(`T3 has not found out yet what ${id} offers: ${file} does not say. Start the T3 server or refresh the instance under Settings → Providers, then try again`);
    await delay(patience.look);
  }
  const models = said.models.filter((model) => !model.isCustom);
  const own = (config.customModels ?? []).map((model) => ({ ...(typeof model === "string" ? { slug: model } : model), isCustom: true }))
    .filter(({ slug }) => !models.some((model) => model.slug === slug));
  return {
    ...said,
    models: [...models, ...own].map((model) =>
      ({ slug: model.slug, aliases: model.aliases ?? [], old: !!model.isLegacy, efforts: effortsOf(client, model) })),
  };
};

// The model T3 starts for `name`. It resolves other names for the models of Claude alone, and a slug goes before them.
export const modelNamed = (client, { models }, name) => models.find(({ slug }) => slug === name) ??
  (client === "claude" ? models.find(({ aliases }) => aliases.some((alias) => alias.toLowerCase() === name.toLowerCase())) : undefined);

// The models for a person to choose from: the current ones, each with the first of its other names.
export const offer = ({ models, updateRequiredModels: newer = [] }) => {
  const names = models.filter(({ old }) => !old).map(({ slug, aliases }) => aliases.length ? `${slug} (${aliases[0]})` : slug);
  return (names.length ? `It offers ${names.join(", ")}` : "It offers no model") +
    (newer.length ? `. A newer version of the client adds ${newer.map(({ slug }) => slug).join(", ")}` : "");
};
