// Codex takes a hook only from the person who runs it, who has to trust it once. So before a session that only reads
// starts on Codex, its instance is asked for the hook that keeps the session from writing (`bin/read-only.mjs`), and the
// hook is tried. Claude Code gets the hook with the copy the session works in (`src/sessions/reading.mjs`).
import { quoted } from "../engine/exec.mjs";
import { readingCopy } from "../engine/files.mjs";
import { BUN_FLAGS, toolPath } from "../engine/tools.mjs";
import { codexHooks, hookRuns } from "./hooks.mjs";
import { instanceSettings, profileOf } from "./profiles.mjs";
import { call } from "./programs.mjs";

export const hookCommand = `bun ${BUN_FLAGS.join(" ")} ${quoted(toolPath("read-only.mjs"))}`;
const GUIDE = "https://github.com/kvokka/t3-workflows/blob/main/docs/clients.md#let-codex-review";

// What the hook has to say of a call in a copy that is only read, as Codex asks it.
const verdict = async (command, tool_name, tool_input) => {
  const cwd = readingCopy("trial", "trial");
  const { code, stdout } = await call("sh", ["-c", command], { input: JSON.stringify({ cwd, tool_name, tool_input }) });
  try {
    return code === 0 ? JSON.parse(stdout).hookSpecificOutput.permissionDecision : code;
  } catch {
    return "nothing";
  }
};
const everyTool = ({ matcher }) => ["", "*", ".*", null, undefined].includes(matcher);
export const checkReader = async (client, instance, cwd) => {
  if (client !== "codex") return;
  const profile = profileOf(client, instance, (await instanceSettings())[instance]);
  const hooks = (await codexHooks(profile, instance, cwd)).filter(({ eventName, command }) => eventName === "preToolUse" && command?.includes("read-only.mjs"));
  const without = (why) => new Error(`Codex on the instance ${instance} could write in a session that only reads: ${why}. Set the hook up as in ${GUIDE}`);
  if (!hooks.length) throw without("it lacks the hook read-only.mjs");
  const works = [];
  for (const hook of hooks) {
    if (!hookRuns(hook) || hook.async || !everyTool(hook)) continue;
    works.push(await verdict(hook.command, "apply_patch", { command: "*** Begin Patch" }) === "deny" &&
      await verdict(hook.command, "Bash", { command: "git status" }) === "allow");
  }
  if (!works.length) throw without("its hook read-only.mjs is not trusted, is turned off or leaves tools out");
  if (!works.includes(true)) throw without("its hook read-only.mjs does not refuse a patch");
};

// The clients and instances that the reading sessions of a workflow run on, each once.
const readersOf = ({ roles, instances }, { workflow, alone, planReviewers = [{}], seamReview = true }) => {
  const plans = workflow !== "review-loop";
  const chosen = [
    roles.reviewer,
    ...(plans ? planReviewers.map((choice) => ({ ...roles.plan_reviewer, ...choice })) : []),
    ...(plans && !alone ? [roles.scout, ...(seamReview ? [roles.seam_reviewer] : [])] : []),
    ...(workflow === "program" ? [roles.architect] : []), // which also reviews the goal at the end
  ];
  return [...new Map(chosen.map(({ client }) => [client, { client, instance: instances[client] }])).values()];
};
export const checkReaders = async (settings, input, cwd) => {
  const readers = readersOf(settings, input);
  for (const { client, instance } of readers) await checkReader(client, instance, cwd);
  return `reviews on ${readers.map(({ instance }) => instance).join(" and ")} can only read`;
};
