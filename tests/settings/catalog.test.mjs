// The roles against what their provider instances offer, as T3 keeps it: models by any name T3 resolves, efforts, the
// person's own models, and an instance that no session can start on.
import assert from "node:assert/strict";
import { mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { after, afterEach, beforeEach, test } from "node:test";
import { sandbox } from "../support/repos.mjs";
import { catalogs } from "../support/catalogs.mjs";
import "../support/runtime.mjs";

const { dir, cleanup } = sandbox("catalog");
after(cleanup);
const { patience } = await import("../../workflows/src/settings/catalog.mjs");
const { checkInstances, instancesOf } = await import("../../workflows/src/settings/instances.mjs");

const data = join(dir, ".t3");
// T3 puts a whole file in place, so a reader never sees half of it.
const save = (path, value) => {
  mkdirSync(dirname(join(data, path)), { recursive: true });
  writeFileSync(join(data, `${path}.new`), typeof value === "string" ? value : JSON.stringify(value));
  renameSync(join(data, `${path}.new`), join(data, path));
};
// T3 as its settings and its look at the clients left it. `looked` changes what it found out, by instance.
const server = (providerInstances = {}, looked = {}) => {
  save("userdata/settings.json", { providerInstances });
  for (const [id, more] of Object.entries(looked)) save(`caches/${id}.json`, { ...catalogs[id] ?? { ...catalogs.codex, instanceId: id }, ...more });
};
const own = { claude: "claudeAgent", codex: "codex" };
const claude = (model, effort = "high") => ({ client: "claude", model, effort });
const codex = (model, effort = "high") => ({ client: "codex", model, effort });
const check = (role, instances = own) => checkInstances(instances, { coder: role });
const usual = { ...patience };
beforeEach(() => Object.assign(patience, { look: 5, wait: 40 }));
afterEach(() => {
  Object.assign(patience, usual);
  rmSync(data, { recursive: true, force: true });
});

test("a model that its instance lacks is refused by its key, with the models the instance offers", async () => {
  await assert.rejects(check(codex("no-such-model")), /roles\.coder\.model: codex has no model no-such-model\. It offers gpt-6\.3-astra, gpt-6\.1-terra, gpt-6-luna\./);
  await assert.rejects(check(claude("claude-made-up")), ({ message }) => {
    assert.match(message, /roles\.coder\.model: claudeAgent has no model claude-made-up\. It offers claude-opus-5-6 \(opus\), claude-sonnet-5-6 \(sonnet\)/);
    assert.doesNotMatch(message, /haiku-4/); // an old one runs, but nobody is sent to it
    return true;
  });
  await assert.rejects(check(codex("opus")), /roles\.coder\.model: codex has no model opus/);
  await assert.rejects(check(claude("gpt-6.3-astra")), /roles\.coder\.model: claudeAgent has no model gpt-6\.3-astra/);
});

test("Claude models go by their slug or any other name T3 resolves, and Codex models by their slug alone", async () => {
  for (const name of ["claude-opus-5-6", "opus", "Opus-5.6", "haiku"]) await check(claude(name));
  await check(codex("gpt-6-luna"));
  const [first, ...rest] = catalogs.codex.models;
  server({}, { codex: { models: [{ ...first, aliases: ["astra"] }, ...rest] } });
  await assert.rejects(check(codex("astra")), /codex has no model astra/);
  await assert.rejects(check(claude("Claude-Opus-5-6")), /has no model Claude-Opus-5-6/);
});

test("an effort is one that the chosen model takes, and a model that takes none is refused", async () => {
  await check(codex("gpt-6.3-astra", "ultra"));
  await assert.rejects(check(codex("gpt-6-luna", "ultra")), /roles\.coder\.effort: gpt-6-luna on codex takes low, medium, high, xhigh, max, not ultra/);
  await assert.rejects(check(claude("opus", "ultra")), /roles\.coder\.effort: claude-opus-5-6 on claudeAgent takes low, .*, not ultra/);
  await assert.rejects(check(claude("haiku-4.5")), /roles\.coder\.effort: claude-haiku-4-5 on claudeAgent takes no effort\. Choose another model/);
});

test("one error names every wrong role and every wrong reviewer of the input", async () => {
  const roles = { reviewer: claude("claude-made-up"), qa: codex("gpt-6-luna", "ultra"), coder: codex("gpt-6.3-astra") };
  await assert.rejects(checkInstances(own, roles, [claude("opus"), codex("gpt-6-luna", "ultra"), claude("no")]), ({ message }) => {
    assert.deepEqual([...message.matchAll(/(?:Settings: |; )([\w[\].]+): /g)].map(([, key]) => key).sort(),
      ["planReviewers[1].effort", "planReviewers[2].model", "roles.qa.effort", "roles.reviewer.model"]);
    return true;
  });
});

test("the person's own models count as T3's settings have them, with the efforts described there or any that T3 passes on", async () => {
  const described = { slug: "shop-described", capabilities: { optionDescriptors: [{ id: "reasoningEffort", type: "select", options: [{ id: "deep" }] }] } };
  // T3's last look still lists a model that the settings no longer have.
  const gone = { slug: "shop-gone", isCustom: true, capabilities: null };
  server({
    codex: { driver: "codex", config: { customModels: ["shop-model", described, "gpt-6-luna"] } },
    claudeAgent: { driver: "claudeAgent", config: { customModels: ["claude-shop"] } },
  }, { codex: { models: [...catalogs.codex.models, gone] } });
  await check(codex("shop-model", "whatever"));
  await check(codex("shop-described", "deep"));
  await assert.rejects(check(codex("shop-described", "high")), /roles\.coder\.effort: shop-described on codex takes deep, not high/);
  await assert.rejects(check(codex("shop-gone")), /has no model shop-gone\. It offers gpt-6\.3-astra, gpt-6\.1-terra, gpt-6-luna, shop-model, shop-described\./);
  // What T3 knows of a model goes before a bare entry of the same name.
  await assert.rejects(check(codex("gpt-6-luna", "ultra")), /roles\.coder\.effort/);
  await check(claude("claude-shop", "max"));
  await assert.rejects(check(claude("claude-shop", "ultra")), /claude-shop on claudeAgent takes low, medium, high, xhigh, max, not ultra/);
});

test("a role is checked against the instance it runs on, and an instance that no role uses is not looked at", async () => {
  server({ "codex-shop": { driver: "codex" }, claudeAgent: { driver: "claudeAgent", enabled: false } }, { "codex-shop": { models: [catalogs.codex.models[2]] } });
  const instances = { claude: "claudeAgent", codex: "codex-shop" };
  await check(codex("gpt-6-luna"), instances);
  await assert.rejects(check(codex("gpt-6.3-astra"), instances), /roles\.coder\.model: codex-shop has no model gpt-6\.3-astra\. It offers gpt-6-luna\./);
  await assert.rejects(check(claude("opus"), instances), /instances\.claude: claudeAgent is turned off in T3/);
});

test("a client that T3 did not find or that is signed out is refused by its instance, and a check that failed otherwise is no proof of either", async () => {
  server({}, { codex: { installed: false, status: "error", message: "Could not start Codex CLI." } });
  await assert.rejects(check(codex("gpt-6-luna")), /instances\.codex: at 2026-\S+ T3 did not find the program of codex for codex\. Install it, .*Settings → Providers\. T3 said: Could not start Codex CLI\.$/);
  server({}, { codex: { status: "error", auth: { status: "unauthenticated" } } });
  await assert.rejects(check(codex("gpt-6-luna")), /instances\.codex: at 2026-\S+ codex was not signed in\. Sign in/);
  server({}, { codex: { status: "error", auth: { status: "unknown" }, message: "Timed out" } });
  await check(codex("gpt-6-luna"));
  server({}, { codex: { status: "error", auth: { status: "unknown" }, models: [], message: "Timed out." } });
  await assert.rejects(check(codex("gpt-6-luna")), /roles\.coder\.model: codex has no model gpt-6-luna\. It offers no model\. T3 said: Timed out\.$/);
  server({}, { claudeAgent: { models: [catalogs.claudeAgent.models[3]], updateRequiredModels: [{ slug: "claude-opus-5-6", minVersion: "9.1.0" }] } });
  await assert.rejects(check(claude("opus")), /has no model opus\. It offers no model\. A newer version of the client adds claude-opus-5-6/);
});

test("a catalog that a starting server has yet to write is waited for, and one that never comes is an error that says what to do", async (t) => {
  const { codex: known } = catalogs;
  t.after(() => { catalogs.codex = known; });
  delete catalogs.codex;
  const absent = /instances\.codex: T3 has not found out yet what codex offers: \S+\/\.t3\/caches\/codex\.json does not say\. Start the T3 server or refresh the instance/;
  await assert.rejects(check(codex("gpt-6-luna")), absent);
  // What T3 writes before it has looked, or of an instance that was turned off or another one at the time, is no answer.
  for (const more of [{ installed: false, status: "warning" }, { enabled: false, installed: false, status: "disabled" }, { driver: "claudeAgent" }, { instanceId: "other" }]) {
    save("caches/codex.json", { ...known, ...more });
    await assert.rejects(check(codex("gpt-6-luna")), absent, JSON.stringify(more));
  }
  patience.wait = 10_000;
  const waiting = check(codex("gpt-6-luna"));
  setTimeout(() => save("caches/codex.json", known), 20);
  await waiting;
  save("caches/codex.json", "{");
  await assert.rejects(check(codex("gpt-6-luna")), /instances\.codex: Cannot read what T3 found out about codex in \S+codex\.json/);
  save("caches/codex.json", { ...known, models: undefined });
  await assert.rejects(check(codex("gpt-6-luna")), /codex\.json lists no models/);
});

test("the table of instances has the built-in ones and those of T3's settings, without their environment", async () => {
  assert.deepEqual(await instancesOf(), {
    claudeAgent: { driver: "claudeAgent", enabled: true, config: {} }, codex: { driver: "codex", enabled: true, config: {} },
  });
  const environment = [{ name: "SHOP_TOKEN", value: "synthetic-secret", sensitive: true }];
  server({
    codex: { driver: "codex", config: { homePath: "/shop/codex", enabled: false }, environment },
    "claude-shop": { driver: "claudeAgent", displayName: "Shop", enabled: true, environment },
  });
  const all = await instancesOf();
  assert.deepEqual(all, {
    claudeAgent: { driver: "claudeAgent", enabled: true, config: {} },
    codex: { driver: "codex", enabled: false, config: { homePath: "/shop/codex", enabled: false } },
    "claude-shop": { driver: "claudeAgent", enabled: true, config: {} },
  });
  assert.doesNotMatch(JSON.stringify(all), /synthetic-secret|SHOP_TOKEN/);
});
