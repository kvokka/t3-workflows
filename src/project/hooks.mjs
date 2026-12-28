// The hooks of Codex. It runs one only as the person trusted it. A new or changed hook stays out of every session, and
// nothing says so there. The app server of Codex tells.
import { execFile } from "node:child_process";
import { askClient } from "./profiles.mjs";

// It answers a line of JSON for each request, until its input ends.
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
const list = (file, env, cwd) => new Promise((done) => {
  const child = execFile(file, ["app-server"], { cwd, env, timeout: 30_000, maxBuffer: 16 << 20 },
    (error, stdout) => done({ code: error?.code, hooks: answerIn(stdout)?.result?.data?.[0]?.hooks }));
  child.stdin.on("error", () => {}); // it ended before it read all: its answer says why
  child.stdin.write(REQUESTS(cwd).map((request) => `${JSON.stringify(request)}\n`).join(""));
  let said = "";
  child.stdout?.on("data", (chunk) => { if (answerIn(said += chunk)) child.stdin.end(); });
});

// The hooks a session of the instance with this `profile` (`profileOf`) would have in `cwd`.
export const codexHooks = async (profile, instance, cwd) => {
  const { code, hooks } = await askClient(profile, (file) => list(file, profile.env, cwd));
  if (hooks) return hooks;
  throw new Error(code === "ENOENT" ? `The instance ${instance} has no Codex: ${profile.file} is not there` : `Codex on the instance ${instance} does not say which hooks it has`);
};
export const hookRuns = ({ enabled, isManaged, trustStatus }) => enabled && (isManaged || trustStatus === "trusted");
