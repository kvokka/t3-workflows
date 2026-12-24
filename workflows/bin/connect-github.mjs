// Makes this T3 server the one that answers the webhooks of every repository of lib/connected.mjs:
//
//   node ~/.t3/workflows/lib/connect-hooks.mjs
//
// The address of the hook of github-comment.mjs lives as long as T3's data and its link to T3 Connect. The script puts
// the present one in place of an older one, or makes the webhook, so it may run at any time and any number of times; the T3
// daemon runs it at each start. A plain node script, not imported by T3. It prints no address: whoever has it may call it.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { setTimeout } from "node:timers/promises";
import { ROOTS } from "../src/settings/connected.mjs";
import { t3Path } from "../src/engine/files.mjs";

const WAIT = 120_000; // for the server and its tunnel, which may both be starting
const OURS = "/wf-github-comment.github/"; // in the address of our webhook, whichever server made it

const run = (file, args, input) => execFileSync(file, args, { input, encoding: "utf8", cwd: file === "gh" ? homedir() : undefined, stdio: ["pipe", "pipe", "pipe"] });

// T3 prints the path of a hook, and the public start of its address only for a scheduled task. That start ends with the
// end of the tunnel's name, which T3 logs at each connection; the log before holds it when this one is just begun.
const address = () => {
  const hook = JSON.parse(run("t3", ["workflow", "hooks", "--json"])).find((h) => h.workflow === "github-comment");
  if (!hook) throw new Error("T3 has no workflow github-comment: apply the dotfiles");
  const { relayUrl } = JSON.parse(run("t3", ["connect", "status", "--json"]));
  const log = t3Path("userdata/logs/relay-client.ndjson");
  const lines = [`${log}.1`, log].filter(existsSync).map((file) => readFileSync(file, "utf8")).join("");
  const key = [...lines.matchAll(/"tunnelName":"[^"]*-([0-9a-f]{16})"/g)].at(-1)?.[1];
  if (!key) throw new Error("T3 Connect has had no tunnel here: run `t3 connect`");
  return hook.path.replace("/api/hooks", `${relayUrl.replace(/\/+$/, "")}/v1/hooks/${key}`);
};
// The address once a request to it reaches this server: only a run it started says so.
const reached = async () => {
  const url = address();
  const response = await fetch(url, { method: "POST", headers: { "x-github-event": "ping" }, body: "{}" });
  if (!(await response.json()).runId) throw new Error(`the hook's address answers ${response.status}: see \`t3 connect status\``);
  return url;
};
const waited = async (until) => {
  try {
    return await reached();
  } catch (error) {
    if (Date.now() > until) throw error;
    await setTimeout(1000);
    return waited(until);
  }
};

const url = await waited(Date.now() + WAIT);
for (const repo of ROOTS.keys()) {
  try {
    const old = JSON.parse(run("gh", ["api", `repos/${repo}/hooks?per_page=100`])).find((h) => h.config.url?.includes(OURS));
    const hook = { active: true, events: ["issue_comment"], config: { url, content_type: "json" } };
    run("gh", ["api", "--method", old ? "PATCH" : "POST", `repos/${repo}/hooks${old ? `/${old.id}` : ""}`, "--input", "-"], JSON.stringify(hook));
    console.log(`${repo}: ${!old ? "connected" : old.config.url === url ? "connected already" : "connected anew, in place of an older address"}`);
  } catch (error) {
    process.exitCode = 1;
    console.error(
      `${repo}: not connected: ${error.stderr?.trim() || error.message}\n` +
        `  A webhook takes an admin of the repository. Its owner makes a token (https://github.com/settings/tokens/new?scopes=admin:repo_hook)\n` +
        `  and runs: GH_TOKEN=<token> node ~/.t3/workflows/lib/connect-hooks.mjs`,
    );
  }
}
