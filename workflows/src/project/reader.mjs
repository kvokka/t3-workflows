// Codex takes a hook only from the person who runs it, who has to trust it once. So before a session that only reads
// starts on Codex, its instance is asked for the hook that keeps the session from writing (`bin/read-only.mjs`), and the
// hook is tried. Claude Code gets the hook with the copy the session works in (`src/sessions/reading.mjs`).
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { readingCopy } from "../engine/files.mjs";
import { instanceSettings, profileOf } from "./profiles.mjs";
import { call } from "./programs.mjs";

const HOOK = fileURLToPath(new URL("../../bin/read-only.mjs", import.meta.url));
export const hookCommand = `node '${HOOK.replaceAll("'", "'\\''")}'`;
const GUIDE = "https://github.com/kvokka/t3-workflows/blob/main/docs/install.md#let-codex-review";

// The hooks a session of Codex in `cwd` would have. Its app server answers a line of JSON for each, until its input ends.
const LISTED = 2; // the id of the request
const REQUESTS = (cwd) => [
  { id: 1, method: "initialize", params: { clientInfo: { name: "t3-workflows", version: "1" }, capabilities: null } },
  { method: "initialized" },
  { id: LISTED, method: "hooks/list", params: { cwds: [cwd] } },
];
const answerIn = (stdout) => {
  for (const line of stdout.split("\n")) {
    try {
      const message = JSON.parse(line);
      if (message.id === LISTED) return message;
    } catch { /* a line still on its way */ }
  }
};
const hooksIn = ({ file, env }, instance, cwd) => new Promise((done, fail) => {
  const child = execFile(file, ["app-server"], { cwd, env, timeout: 30_000, maxBuffer: 16 << 20 }, (error, stdout) => {
    const hooks = answerIn(stdout)?.result?.data?.[0]?.hooks;
    if (hooks) done(hooks);
    else fail(new Error(error?.code === "ENOENT" ? `The instance ${instance} has no Codex: ${file} is not there` : `Codex on the instance ${instance} does not say which hooks it has`));
  });
  child.stdin.on("error", () => {}); // it ended before it read all: its answer says why
  child.stdin.write(REQUESTS(cwd).map((request) => `${JSON.stringify(request)}\n`).join(""));
  let said = "";
  child.stdout?.on("data", (chunk) => { if (answerIn(said += chunk)) child.stdin.end(); });
});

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
  const hooks = (await hooksIn(profile, instance, cwd)).filter(({ eventName, command }) => eventName === "preToolUse" && command?.includes("read-only.mjs"));
  const without = (why) => new Error(`Codex on the instance ${instance} could write in a session that only reads: ${why}. Set the hook up as in ${GUIDE}`);
  if (!hooks.length) throw without("it lacks the hook read-only.mjs");
  const works = [];
  for (const hook of hooks) {
    if (!hook.enabled || hook.async || !everyTool(hook) || !(hook.isManaged || hook.trustStatus === "trusted")) continue;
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
