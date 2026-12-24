// The settings file of the person who runs the workflows: its defaults, what it may say, and what refuses it.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { sandbox } from "../support/repos.mjs";
import "../support/runtime.mjs";

const { dir: home, cleanup } = sandbox("settings");
after(cleanup);
const { loadSettings, settingsFrom, settingsPath } = await import("../../workflows/src/settings/file.mjs");

const FILE = join(home, "config", "settings.toml");
const read = (...lines) => settingsFrom(lines.join("\n"), FILE);
const claude = (model, effort = "high") => ({ client: "claude", model, effort });
const codex = (model, effort = "high") => ({ client: "codex", model, effort });
const defaults = {
  language: "English",
  url: null,
  instances: { claude: "claudeAgent", codex: "codex" },
  roles: {
    architect: codex("gpt-6.3-astra"), seam_reviewer: codex("gpt-6.3-astra"), coder: codex("gpt-6.3-astra"),
    plan_reviewer: claude("opus"), seam: claude("opus"), reviewer: claude("opus"),
    scout: claude("sonnet"),
    qa: codex("gpt-6.1-terra", "medium"),
    summarizer: codex("gpt-6.1-terra"),
  },
  commands: { identity: null, repositories: {} },
};
// Settings kept in `folder`, the configuration folder of a person.
const keep = (folder, text) => {
  const file = join(folder, "t3-workflows", "settings.toml");
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
  return file;
};
// Loads with $XDG_CONFIG_HOME set to `value`, or unset.
const loadFrom = async (value) => {
  const before = process.env.XDG_CONFIG_HOME;
  if (value === undefined) delete process.env.XDG_CONFIG_HOME;
  else process.env.XDG_CONFIG_HOME = value;
  try {
    return { path: settingsPath(), settings: await loadSettings() };
  } finally {
    process.env.XDG_CONFIG_HOME = before;
  }
};

test("without a file, and with an empty one, every setting has its default", async () => {
  assert.deepEqual((await loadFrom(join(home, "nothing-here"))).settings, defaults);
  assert.deepEqual(read(""), defaults);
});

test("a file changes what it names and leaves the rest at the defaults", () => {
  assert.deepEqual(read(
    "[owner]", 'language = "Italian"', 't3_url = "https://t3.example.org/"',
    "[instances]", 'claude = "claude-coder"',
    "[roles.reviewer]", 'effort = "max"',
    "[roles.scout]", 'client = "codex"', 'model = "gpt-6.1-terra"', 'effort = "ultra"',
  ), {
    ...defaults,
    language: "Italian",
    url: "https://t3.example.org/",
    instances: { ...defaults.instances, claude: "claude-coder" },
    roles: { ...defaults.roles, reviewer: claude("opus", "max"), scout: codex("gpt-6.1-terra", "ultra") },
  });
});

test("the file lies under $XDG_CONFIG_HOME, and under .config of the home directory when that is unset or relative", async () => {
  const own = join(home, "xdg");
  const files = [keep(own, '[owner]\nlanguage = "Dutch"\n'), keep(join(home, ".config"), '[owner]\nlanguage = "Welsh"\n')];
  for (const [value, file, language] of [[own, files[0], "Dutch"], [undefined, files[1], "Welsh"], ["", files[1], "Welsh"], ["xdg", files[1], "Welsh"]]) {
    const { path, settings } = await loadFrom(value);
    assert.equal(path, file);
    assert.equal(settings.language, language);
  }
});

test("a file that cannot be read or does not parse is named in the error and never taken for a missing one", async () => {
  assert.throws(() => read('[owner]\nlanguage = "Dutch'), new RegExp(`${FILE} does not parse as TOML`));
  const blocked = join(home, "blocked");
  mkdirSync(join(blocked, "t3-workflows", "settings.toml"), { recursive: true });
  await assert.rejects(loadFrom(blocked), /Cannot read the settings in .*blocked.*: EISDIR/);
});

test("one error lists the unknown keys of every level, and says where a known key outside its group belongs", () => {
  assert.throws(() => read(
    "colour = 1",
    'language = "Dutch"',
    "[owner]", 'nickname = "x"', 'identity = "~/.ssh/key"',
    "[roles]", 'codex = "my-codex"',
    "[roles.painter]", 'model = "opus"',
    "[roles.reviewer]", 'modle = "opus"',
    "[repositories]", '"octocat/shop" = "~/shop"',
    "[limits]", "reviews = 9",
  ), ({ message }) => {
    assert.ok(message.startsWith(`Settings in ${FILE}: `), message);
    assert.deepEqual(message.slice(message.indexOf(": ") + 2, -1).split("; "), [
      "unknown key colour",
      "language belongs to owner: write it as owner.language",
      "unknown key owner.nickname",
      "owner.identity belongs to commands: write it as commands.identity",
      "repositories belongs to commands: write it as commands.repositories",
      "unknown key limits",
      "roles.codex belongs to instances: write it as instances.codex",
      "unknown key roles.painter",
      "unknown key roles.reviewer.modle",
    ]);
    return true;
  });
});

test("a role whose client, model and effort do not fit is refused, also when only one of them was changed", () => {
  for (const [lines, error] of [
    [['client = "claude"'], /roles\.coder\.model: gpt-6\.3-astra does not run on the client claude/],
    [['model = "opus"'], /roles\.coder\.model: opus does not run on the client codex/],
    [['model = "claude-opus-5-6"'], /roles\.coder\.model: claude-opus-5-6 does not run on the client codex/],
    [['client = "gemini"'], /roles\.coder\.client must be claude or codex/],
    [["model = 5"], /roles\.coder\.model must name a model/],
    [['model = " "'], /roles\.coder\.model must name a model/],
    [['effort = "extreme"'], /roles\.coder\.effort must be one of low, .*ultra/],
    [['client = "claude"', 'model = "opus"', 'effort = "ultra"'], /roles\.coder\.effort must be one of low, medium, high, xhigh, max\./],
  ]) assert.throws(() => read("[roles.coder]", ...lines), error);
  assert.throws(() => read("[roles]", 'coder = "opus"'), /roles\.coder must be a table/);
});

test("a value that cannot work is refused with its key", () => {
  for (const [lines, error] of [
    [['owner = "me"'], /owner must be a table/],
    [["[owner]", 'language = " "'], /owner\.language must name a language/],
    [["[owner]", 't3_url = "t3.example.org"'], /owner\.t3_url must be an http or https address/],
    [["[owner]", 't3_url = "http://t3 example"'], /owner\.t3_url must be an http or https address/],
    [["[instances]", 'codex = ""'], /instances\.codex must name a provider instance/],
    [["[commands]", 'identity = ""'], /commands\.identity must be the path of an SSH key/],
    [["[commands]", 'repositories = ["octocat/shop"]'], /commands\.repositories must be a table/],
    [["[commands.repositories]", 'shop = "~/shop"'], /commands\.repositories\."shop" must be named owner\/repository/],
    [["[commands.repositories]", '"octocat/shop" = 5'], /commands\.repositories\."octocat\/shop" must be the path/],
    [["[commands.repositories]", '"octocat/shop" = "a"', '"Octocat/Shop" = "b"'], /commands\.repositories\."Octocat\/Shop" is given twice/],
  ]) assert.throws(() => read(...lines), error);
});

test("a path starts at the home directory after ~, else at the folder of the file, and GitHub's names ignore case", () => {
  assert.deepEqual(read(
    "[commands]", 'identity = "../keys/age"',
    "[commands.repositories]", '"Octocat/Shop" = "~/work/shop"', '"octocat/home" = "~"', '"octocat/api" = "/srv/api"', '"octocat/web" = "web"', '"octocat/tilde" = "~web"',
  ).commands, {
    identity: join(home, "keys/age"),
    repositories: {
      "octocat/shop": join(home, "work/shop"), "octocat/home": home, "octocat/api": "/srv/api",
      "octocat/web": join(home, "config/web"), "octocat/tilde": join(home, "config/~web"),
    },
  });
});
