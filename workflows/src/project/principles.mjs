// Engineering Principles in a project: the plugin gives each session the laws of its preset. A run asks it before the first
// session whether a launch would hold. The revisions of the other repositories that a task works with: refs.mjs.
import { realpath, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { parse } from "smol-toml";
import { forPeople, parsed } from "../engine/secrets.mjs";
import { git, optional, textAt } from "../git/read.mjs";
import { inCopy } from "./checkout.mjs";
import { codexHooks, hookRuns } from "./hooks.mjs";
import { originOf } from "./platform.mjs";
import { instanceSettings, pluginIn, profileOf } from "./profiles.mjs";
import { call } from "./programs.mjs";

const SETTINGS = ".engineering-principles.toml";

const connection = async (path, commit) => {
  const source = await textAt(path, commit, SETTINGS);
  if (source === undefined) return null;
  let settings;
  try {
    settings = parse(source);
  } catch (cause) {
    throw new Error(`${SETTINGS} of ${path} does not parse: ${cause.message.split("\n")[0]}`, { cause });
  }
  const { platform, platformPath } = settings;
  return typeof platform === "string" ? { platform, ...(typeof platformPath === "string" && { platformPath }) } : null;
};
// A session takes the revision file only in a repository that is connected to the platform. The plugin refuses the
// first message elsewhere.
export const connectedTo = async (path, commit, platform) => {
  const connected = await connection(path, commit);
  if (!connected?.platformPath) return false;
  return connected.platform.toLowerCase() === (await originOf(platform)).toLowerCase();
};
// The text of the file that gives a session these branches or commits of the other repositories.
export const refsText = (refs) => `[refs]\n${Object.entries(refs).map(([repo, ref]) => `${repo} = ${JSON.stringify(ref)}`).join("\n")}\n`;
// The laws and the presets a repository takes from its platform, as the Git objects that hold them; "" without any. `checkout` is the
// platform's worktree in an epic. Otherwise its default branch counts, as for a session that names no revision: the local one, or that of the last fetch
// where there is none. The plugin reads the platform on GitHub where the settings name no copy of it here, also in an epic, so the newest commit there tells of a change.
export const sharedLaws = async (project, commit, checkout) => {
  const connected = await connection(project, commit);
  if (!connected) return "";
  // By a link to the project, its neighbours are elsewhere.
  const cwd = connected.platformPath && (checkout ?? resolve(await realpath(project), connected.platformPath));
  if (!cwd || !await stat(cwd).catch(optional)) return (await git(project, ["ls-remote", "--exit-code", `https://github.com/${connected.platform}.git`, "HEAD"])).split("\t")[0];
  const at = async (ref, path) => (await git(cwd, ["rev-parse", "--verify", "--quiet", `${ref}:${path}`], 1))?.trim() ?? "";
  const remote = checkout ? null : (await git(cwd, ["symbolic-ref", "--quiet", "refs/remotes/origin/HEAD"], 1))?.trim();
  const local = remote?.replace(/^refs\/remotes\/origin\//, "refs/heads/");
  const ref = !remote ? "HEAD" : await git(cwd, ["show-ref", "--verify", "--quiet", local], 1) === null ? remote : local;
  return (await Promise.all(["engineering/laws", "engineering/platform-presets.toml"].map((path) => at(ref, path)))).join(" ").trim();
};

// The sessions a workflow starts in one repository, each as the client, the instance and the preset it runs with. The
// architect, the reviewers of its plan and QA work in the platform alone. `member`: another repository of the product.
// `alone`: a product of one, where a review loop builds each milestone. `presetOf` comes from `src/settings/roles.mjs`,
// `planReviewers` and `seamReview` from the input of the run.
export const sessionsIn = ({ roles, instances }, presetOf, { workflow, member, alone, planReviewers = [{}], seamReview = true }) => {
  const plans = workflow !== "review-loop";
  const names = [
    ...(plans && !member ? ["architect", "plan_reviewer"] : []),
    ...(plans && !alone ? ["scout", "seam", ...(seamReview ? ["seam_reviewer"] : [])] : []),
    "coder", "reviewer", "summarizer",
    ...(workflow === "program" && !member ? ["qa"] : []),
  ];
  return names.flatMap((name) => (name === "plan_reviewer" ? planReviewers : [{}]).map((choice) => {
    const { client } = { ...roles[name], ...choice };
    return { client, instance: instances[client], preset: presetOf(name) };
  }));
};

// The events at which the plugin gives a session its laws and checks its edits, by its guide for workflows
// (standards/t3-workflows.md there), as Codex names them. A session that lacks one goes on without that part of it.
const EVENTS = ["sessionStart", "userPromptSubmit", "subagentStart", "preToolUse", "postToolUse", "stop"];
// Codex leaves hooks out until the person trusts them, and again after each update of the plugin.
const checkHooks = async (instance, worktree, instances, plugin) => {
  const hooks = await codexHooks(profileOf("codex", instance, instances[instance]), instance, worktree);
  const own = hooks.filter(({ pluginId }) => pluginId === plugin.id);
  const refusal = (why, what) => new Error(`On the instance ${instance}, Codex ${why}. Its sessions would get no laws or only a part of them. ${what}`);
  if (own.some((hook) => !hookRuns(hook)))
    throw refusal("leaves out hooks of Engineering Principles, since they are new, changed or turned off",
      "Start codex with the home of this instance and trust them in /hooks");
  const missing = EVENTS.filter((event) => !own.some(({ eventName }) => eventName === event));
  if (missing.length) throw refusal(`has no hook of Engineering Principles for ${missing.join(", ")}`, "Install the plugin there again and trust its hooks in /hooks");
};

class Refusal extends Error {}
export const NOT_INSTALLED = "Engineering Principles is not installed here: sessions get no laws from it";
// Whether the plugin would take these sessions in `worktree`, each asked in the profile it runs in: `said`, null where no
// profile has the plugin, and `note`, what a person should know. A refusal is an error.
export const presetsIn = async (worktree, sessions, { refs } = {}) => {
  const profiles = new Map();
  for (const { client, instance, preset } of sessions) {
    const key = `${client} ${instance}`;
    profiles.set(key, { client, instance, presets: new Set([...profiles.get(key)?.presets ?? [], preset]) });
  }
  const instances = await instanceSettings();
  const accepted = new Set();
  const lacking = [];
  const parts = new Set();
  const asked = new Set(); // two profiles can share one installation
  for (const { client, instance, presets } of profiles.values()) {
    const plugin = await pluginIn(client, instance, worktree, instances);
    if (!plugin) lacking.push(instance);
    else if (client === "codex") await checkHooks(instance, worktree, instances, plugin);
    const { root } = plugin ?? {};
    for (const preset of root ? presets : []) {
      accepted.add(preset);
      if (asked.has(`${root} ${preset}`)) continue;
      asked.add(`${root} ${preset}`);
      const { code, stdout, stderr } = await call("python3", ["-B", join(root, "hooks/session/start.py"),
        "--project", worktree, "--check-preset", preset, ...(refs ? ["--refs", refs] : [])], { cwd: worktree });
      if (code === "ENOENT") throw new Error(`On the instance ${instance}, Engineering Principles needs python3, which is not on the PATH of the T3 server`);
      if (code !== 0)
        throw new (typeof code === "number" ? Refusal : Error)(`On the instance ${instance}, Engineering Principles refuses a session with the preset ${preset} in ${worktree}: ${(stdout + stderr).trim() || code}`);
      const policy = parsed(`Engineering Principles on the instance ${instance}`, stdout);
      if (policy.interfaceVersion !== 1) throw new Error(`On the instance ${instance}, Engineering Principles answers in ${policy.interfaceVersion === undefined ? "a format without a version" : `version ${policy.interfaceVersion} of its format`}, and a run reads version 1. Update the plugin there, or these workflows`);
      for (const { name } of policy.split) parts.add(name);
    }
  }
  if (!accepted.size) return { said: null, note: NOT_INSTALLED };
  return {
    said: `Engineering Principles accepts ${[...accepted].join(" and ")}` + (parts.size ? `. It sends in parts: ${forPeople([...parts].join(", "))}` : ""),
    note: lacking.length ? `Engineering Principles is not in the profile of ${lacking.join(" and ")}: its sessions get no laws` : null,
  };
};
// The same as one text, for the result of a step.
export const checkPresets = async (...args) => Object.values(await presetsIn(...args)).filter(Boolean).join(". ");
// The same for a repository that has no worktree of the run yet, at the commit the run starts from.
export const checkPresetsAt = ({ path, base }, ...more) => inCopy(path, base, (copy) => checkPresets(copy, ...more));
// What the plugin itself has against one of these sessions, null for nothing. A commit can mend that. Anything else that
// keeps a session from its laws, such as hooks a person has to trust, is still an error, and hides no refusal of another.
export const refusalOf = async (worktree, sessions, ...more) => {
  let unknown;
  for (const instance of new Set(sessions.map((session) => session.instance))) {
    try {
      await presetsIn(worktree, sessions.filter((session) => session.instance === instance), ...more);
    } catch (cause) {
      if (cause instanceof Refusal) return cause.message;
      unknown ??= cause;
    }
  }
  if (unknown) throw unknown;
  return null;
};
