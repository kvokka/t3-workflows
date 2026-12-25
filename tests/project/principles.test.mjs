// Engineering Principles before the first session: asked in the client profile of every role, by the program, home and
// arguments that T3 gives its sessions, and in every repository that a run can touch. Scripts play the clients.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, test } from "node:test";
import { sandbox } from "../support/repos.mjs";
import { commands, git, principlesHooks, refused } from "../support/runtime.mjs";

const { checkPresetsAt, NOT_INSTALLED, presetsIn, sessionsIn } = await import("../../workflows/src/project/principles.mjs");
const { TESTED } = await import("../../workflows/src/project/programs.mjs");
const { settingsFrom } = await import("../../workflows/src/settings/file.mjs");
const { presetOf, ROLES_OF } = await import("../../workflows/src/settings/roles.mjs");

const { PATH } = process.env;
afterEach(() => {
  process.env.PATH = PATH;
  delete process.env.T3CODE_HOME;
  commands.on = null;
});
const LOOP = { workflow: "review-loop" };
const sessions = (toml = "", what = LOOP) => sessionsIn(settingsFrom(toml, "settings.toml"), presetOf, what);

// A machine whose clients list what is in the file `plugins` of their home: Claude Code and Codex each in its format.
// `install(home)` puts the plugin of a home in place. Its hook notes the preset and the checkout it is asked about, and
// refuses what `refuse(home, preset, why)` names. `trust(home, hooks)`: the hooks that Codex reports there, by default
// those of the plugin as a person trusted them. `t3(instances)` writes the settings of T3.
const machine = (t) => {
  const { dir, repo, cleanup } = sandbox("principles");
  t.after(cleanup);
  const at = (...parts) => join(dir, ...parts);
  const write = (path, text, mode) => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text, { mode });
  };
  const client = (path, home) => write(path, `#!/bin/sh
echo "$(basename "$0") $* in $(basename "$PWD")" >> '${at("calls")}'
test "$1" = --version && echo "client 9.8.7" && exit
test "$1" = app-server && while read -r line; do case "$line" in *hooks/list*) cat "${home}/hooks"; echo;; esac; done && exit
cat "${home}/plugins"\n`, 0o755);
  client(at("bin/claude"), "${CLAUDE_CONFIG_DIR:-$HOME/.claude}");
  client(at("bin/codex"), "${CODEX_HOME:-$HOME/.codex}");
  for (const home of [".claude", ".codex"]) write(at(home, "plugins"), home === ".claude" ? "[]" : '{"installed":[],"available":[]}');
  const list = (home, codex, enabled) => write(at(home, "plugins"), JSON.stringify(codex
    ? { installed: [{ pluginId: "engineering-principles@o", enabled, source: { path: at(home, "plugin") } }] }
    : [{ id: "engineering-principles@o", enabled, installPath: at(home, "plugin") }]));
  const refuse = (home, preset, why) => write(at(home, "plugin/hooks/session/start.py"), `import os, sys
where, preset = sys.argv[2], sys.argv[4]
open('${at("asked")}', 'a').write(f'${home} {preset} {os.path.basename(where)}\\n')
if preset == '${preset}': sys.exit('${why}')
print('{"interfaceVersion": 1, "split": [{"name": "laws/' + preset + '.md"}]}')\n`);
  const trust = (home, ...hooks) => write(at(home, "hooks"), JSON.stringify({ id: 2, result: { data: [{ hooks }] } }));
  const install = (home, { codex = false, enabled = true } = {}) => {
    list(home, codex, enabled);
    if (codex) trust(home, ...principlesHooks);
    refuse(home, "none", "");
  };
  const read = (name) => existsSync(at(name)) ? readFileSync(at(name), "utf8").split("\n").filter(Boolean) : [];
  process.env.PATH = `${at("bin")}:${PATH}`;
  process.env.T3CODE_HOME = at("t3");
  return {
    at, client, dir, install, refuse, repo, trust, write, shop: repo("shop"),
    t3: (providerInstances) => write(at("t3/userdata/settings.json"), JSON.stringify({ providerInstances })),
    asked: () => read("asked"), calls: () => read("calls").filter((call) => !call.includes("app-server")),
  };
};

test("each role is checked by the plugin of the profile it runs in, with the preset it gets there", async (t) => {
  const { asked, install, shop } = machine(t);
  install(".claude");
  install(".codex", { codex: true });
  const { said, note } = await presetsIn(shop, sessions());
  assert.equal(note, null);
  assert.equal(said, "Engineering Principles accepts coder and utility. It sends in parts: laws/coder.md, laws/utility.md");
  assert.deepEqual(asked(), [".codex coder shop", ".codex utility shop", ".claude coder shop"]);
});

test("a machine with one client finds the plugin there and never asks for the other", async (t) => {
  const { asked, at, calls, install, shop, write } = machine(t);
  write(at("bin/claude"), "#!/bin/sh\necho 'Claude Code was asked' >&2; exit 1\n", 0o755);
  install(".codex", { codex: true });
  const roles = ["coder", "reviewer", "summarizer"].map((role) => `${role} = { client = "codex", model = "gpt-6-luna", effort = "high" }`);
  assert.match((await presetsIn(shop, sessions(`[roles]\n${roles.join("\n")}\n`))).said, /accepts coder and utility/);
  assert.deepEqual(calls(), ["codex plugin list --json --disable remote_plugin in shop"]);
  assert.deepEqual(asked(), [".codex coder shop", ".codex utility shop"]);
});

test("a profile without the plugin or without its client is a note with its name, and no plugin at all is a note too", async (t) => {
  const { at, install, shop, t3, write } = machine(t);
  assert.deepEqual(await presetsIn(shop, sessions()), { said: null, note: NOT_INSTALLED });
  install(".claude", { enabled: false });
  assert.deepEqual(await presetsIn(shop, sessions()), { said: null, note: NOT_INSTALLED });
  install(".claude");
  const { said, note } = await presetsIn(shop, sessions());
  assert.match(said, /accepts coder\./);
  assert.equal(note, "Engineering Principles is not in the profile of codex: its sessions get no laws");
  t3({ mine: { driver: "codex", config: { binaryPath: at("no/codex") } } });
  assert.match((await presetsIn(shop, sessions('[instances]\ncodex = "mine"\n'))).note, /not in the profile of mine:/);
  write(at("bin/claude"), '#!/bin/sh\ntest "$1" = --version && echo 9.8.7 || { echo "settings.json is broken" >&2; exit 1; }\n', 0o755);
  // A client that does not answer says nothing about its plugins.
  await assert.rejects(presetsIn(shop, sessions()), ({ message }) => {
    assert.match(message, /^claude 9\.8\.7 on the instance claudeAgent does not say which plugins it has: settings\.json is broken\. Tested with claude/);
    assert.ok(message.includes(TESTED.claude));
    return true;
  });
  write(at("bin/claude"), "#!/bin/sh\necho hello\n", 0o755);
  await assert.rejects(presetsIn(shop, sessions()), /gave another answer than expected/);
});

test("an instance is asked with the program, the home and the environment that T3 gives it, and its values stay out of errors", async (t) => {
  const { asked, at, client, install, shop, t3 } = machine(t);
  const instances = '[instances]\nclaude = "claude-work"\ncodex = "codex-work"\n';
  client(at("own/claude-wrapper"), "$CLAUDE_CONFIG_DIR");
  install("profiles/claude");
  install("profiles/codex", { codex: true });
  t3({
    "claude-work": { driver: "claudeAgent", config: { binaryPath: "~/own/claude-wrapper", homePath: "~/profiles/claude" } },
    "codex-work": { driver: "codex", config: { homePath: "~/.codex", shadowHomePath: "~/profiles/codex" } },
  });
  assert.equal((await presetsIn(shop, sessions(instances))).note, null);
  assert.deepEqual(asked(), ["profiles/codex coder shop", "profiles/codex utility shop", "profiles/claude coder shop"]);
  // The environment of an instance can name its home as well.
  t3({
    "claude-work": { driver: "claudeAgent", environment: [{ name: "CLAUDE_CONFIG_DIR", value: "~/profiles/claude" }] },
    "codex-work": { driver: "codex", environment: [{ name: "CODEX_HOME", value: "~/profiles/codex" }] },
  });
  assert.equal((await presetsIn(shop, sessions(instances))).note, null);
  assert.equal(asked().length, 6);
  client(at("own/claude-wrapper"), "$REGION/$ACCOUNT");
  process.env.ACCOUNT = "inherited";
  t.after(() => { delete process.env.ACCOUNT; });
  t3({ "claude-work": { driver: "claudeAgent", config: { binaryPath: at("own/claude-wrapper") }, environment: [
    { name: "REGION", value: "/nowhere/private-region", sensitive: false }, { name: "ACCOUNT", value: "", sensitive: true, valueRedacted: true },
  ] } });
  await assert.rejects(presetsIn(shop, sessions('[instances]\nclaude = "claude-work"\n')), ({ message }) => {
    assert.match(message, /on the instance claude-work does not say .*\[withheld\]\/\/?plugins/);
    assert.doesNotMatch(message, /private-region|inherited/);
    return true;
  });
});

test("the launch arguments of a Claude instance count, for they can turn the plugin on or off", async (t) => {
  const { calls, shop, t3 } = machine(t);
  t3({ claudeAgent: { driver: "claudeAgent", config: {
    launchArgs: `--chrome --settings=old.json --settings "~/my settings.json" --plugin-dir ~/one --model opus --plugin-dir='~/two'`,
  } } });
  await presetsIn(shop, sessions());
  const { HOME } = process.env;
  assert.ok(calls().includes(`claude --settings=${HOME}/my settings.json --plugin-dir=${HOME}/one --plugin-dir=${HOME}/two plugin list --json in shop`), calls().join("\n"));
});

test("the Codex that T3 installed itself is asked in the home T3 made for the instance", async (t) => {
  const { asked, at, client, install, shop, t3, write } = machine(t);
  install("t3/userdata/providers/codex/mine/shadow", { codex: true });
  client(at("t3/tools/codex/1.2.3/bin/codex"), "$CODEX_HOME");
  write(at("t3/tools/codex/active.json"), '{"version":"1.2.3"}');
  t3({ mine: { driver: "codex", config: { setupMode: "managed", binaryPath: at("none/codex") } } });
  await presetsIn(shop, sessions('[instances]\ncodex = "mine"\n'));
  assert.deepEqual(asked(), ["coder", "utility"].map((preset) => `t3/userdata/providers/codex/mine/shadow ${preset} shop`));
});

test("a refusal names the profile, the preset and the repository, and python3 is named where it is missing", async (t) => {
  const { install, refuse, shop } = machine(t);
  install(".claude");
  install(".codex", { codex: true });
  refuse(".codex", "utility", "unknown key platfrom");
  await assert.rejects(presetsIn(shop, sessions()), /^Error: On the instance codex, Engineering Principles refuses a session with the preset utility in .*shop: unknown key platfrom$/);
  // Only the reviewer runs on Claude Code, with another preset.
  refuse(".codex", "none", "");
  refuse(".claude", "utility", "unknown key platfrom");
  assert.equal((await presetsIn(shop, sessions())).note, null);
  commands.on = (file) => file === "python3" ? Object.assign(refused(), { code: "ENOENT" }) : undefined;
  await assert.rejects(presetsIn(shop, sessions()), /On the instance codex, Engineering Principles needs python3, which is not on the PATH/);
});

test("a plugin whose hooks Codex leaves out would give no laws, so it stops the run and the reason says what to do", async (t) => {
  const { asked, install, shop, trust } = machine(t);
  install(".codex", { codex: true });
  const other = { eventName: "stop", enabled: true, isManaged: false, trustStatus: "untrusted", pluginId: "cards@o" };
  trust(".codex", ...principlesHooks, other);
  assert.match((await presetsIn(shop, sessions())).said, /accepts coder/);
  trust(".codex", ...principlesHooks.map((hook) => ({ ...hook, isManaged: true, trustStatus: "managed" })));
  assert.match((await presetsIn(shop, sessions())).said, /accepts coder/);
  const before = asked().length;
  const [first, ...rest] = principlesHooks;
  // The plugin has several hooks for an event, and each brings a part of the laws.
  for (const hooks of [[...principlesHooks, { ...first, trustStatus: "modified" }], [...rest, { ...first, trustStatus: "untrusted" }], [...rest, { ...first, enabled: false }]]) {
    trust(".codex", ...hooks);
    await assert.rejects(presetsIn(shop, sessions()), /^Error: On the instance codex, Codex leaves out hooks of Engineering Principles, .* trust them in \/hooks$/);
  }
  assert.equal(asked().length, before);
});

test("each event the plugin needs has a hook of this plugin, or the run stops and names the event", async (t) => {
  const { asked, install, shop, trust } = machine(t);
  install(".codex", { codex: true });
  const refused = (hooks, events) => {
    trust(".codex", ...hooks);
    return assert.rejects(presetsIn(shop, sessions()), ({ message }) => {
      assert.ok(message.includes(`On the instance codex, Codex has no hook of Engineering Principles for ${events}. Its sessions would get no laws`), message);
      return true;
    });
  };
  const events = ["sessionStart", "userPromptSubmit", "subagentStart", "preToolUse", "postToolUse", "stop"];
  for (const event of events) {
    const others = principlesHooks.filter(({ eventName }) => eventName !== event);
    await refused(others, event);
    // Neither another plugin nor another copy of this one stands in for it.
    for (const pluginId of ["cards@o", "engineering-principles@elsewhere"]) await refused([...others, { ...principlesHooks[0], eventName: event, pluginId }], event);
  }
  await refused([principlesHooks.at(-1)], events.slice(0, -1).join(", "));
  await refused([], events.join(", "));
  assert.deepEqual(asked(), []);
});

test("a plugin that answers in another format is named with its instance and what to update", async (t) => {
  const { install, shop } = machine(t);
  install(".codex", { codex: true });
  for (const [answer, said] of [[{ split: [] }, "a format without a version"], [{ interfaceVersion: 2, split: [] }, "version 2 of its format"]]) {
    commands.on = (file) => file === "python3" ? JSON.stringify(answer) : undefined;
    await assert.rejects(presetsIn(shop, sessions()), new RegExp(`On the instance codex, Engineering Principles answers in ${said}, and a run reads version 1\\. Update the plugin`));
  }
});

test("a repository without a worktree is asked at the commit the run starts from, in a copy that is gone afterwards", async (t) => {
  const { asked, install, refuse, shop } = machine(t);
  install(".codex", { codex: true });
  const base = git(shop, "rev-parse", "HEAD");
  git(shop, "commit", "-qm", "later", "--allow-empty");
  writeFileSync(join(shop, ".git/hooks/post-checkout"), "#!/bin/sh\ntouch hooked\nexit 1\n", { mode: 0o755 });
  assert.match(await checkPresetsAt({ path: shop, base }, sessions()), /accepts coder and utility/);
  assert.deepEqual(asked(), [".codex coder checkout", ".codex utility checkout"]);
  refuse(".codex", "coder", "in ' + os.popen('git -C ' + where + ' rev-parse HEAD').read().strip() + ' at ' + where + '");
  await assert.rejects(checkPresetsAt({ path: shop, base }, sessions()), ({ message }) => {
    assert.equal(message, `On the instance codex, Engineering Principles refuses a session with the preset coder in ${shop} at ${base}: in ${base} at ${shop} at ${base}`);
    return true;
  });
  assert.equal(git(shop, "worktree", "list", "--porcelain").match(/^worktree /gm).length, 1);
  assert.equal(git(shop, "status", "--porcelain"), "");
});

test("the roles of each workflow are asked for where they work, and those the input leaves out are not", () => {
  const settings = settingsFrom("", "settings.toml");
  // The roles themselves in place of their presets.
  const roles = (what) => sessionsIn(settings, (role) => role, what).map(({ preset }) => preset).sort();
  for (const [workflow, all] of Object.entries(ROLES_OF)) assert.deepEqual(roles({ workflow }), [...all].sort(), workflow);
  const loop = ["coder", "reviewer", "summarizer"];
  for (const workflow of ["epic", "program"]) assert.deepEqual(roles({ workflow, member: true }), [...loop, "scout", "seam", "seam_reviewer"].sort());
  assert.deepEqual(roles({ workflow: "program", alone: true }), [...loop, "architect", "plan_reviewer", "qa"].sort());
  assert.deepEqual(roles({ workflow: "epic", member: true, seamReview: false }), [...loop, "scout", "seam"].sort());
  assert.ok(!roles({ workflow: "epic", planReviewers: [] }).includes("plan_reviewer"));
  const reviewers = sessionsIn(settings, (role) => role, { workflow: "epic", planReviewers: [{}, { client: "codex" }] });
  assert.deepEqual(reviewers.filter(({ preset }) => preset === "plan_reviewer").map(({ instance }) => instance), ["claudeAgent", "codex"]);
});
