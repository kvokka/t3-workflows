#!/usr/bin/env -S bun --config=/dev/null --no-env-file
// Makes this T3 server the one that answers the webhooks of every repository in `commands.repositories` of the
// settings.
//
//   bin/connect-github.mjs
//
// The address of the hook of github-comment.mjs lives as long as T3's data and its link to T3 Connect. The script puts
// the present one in place of an older one, or makes the webhook. So it may run at any time and any number of times,
// for example at each start of the server. It prints no address: whoever has it may call it. Exit code 1: a repository
// is not connected, or nobody can tell, and the message says why. 2: an argument, since the settings say all.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { setTimeout } from "node:timers/promises";
import { parseArgs } from "node:util";
import { t3Path } from "../src/engine/files.mjs";
import { pauseAfter, retried } from "../src/engine/network.mjs";
import { forPeople, hide } from "../src/engine/secrets.mjs";
import { nameOf } from "../src/project/platform.mjs";
import { loadSettings, settingsPath } from "../src/settings/file.mjs";

const WAIT = 120_000; // for the server and its tunnel, which may both be starting
const OURS = "/wf-github-comment.github/"; // in the address of our webhook, whichever server made it

const run = (file, args, { input, cwd = homedir() } = {}) =>
  execFileSync(file, args, { input, cwd, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"], timeout: 60_000 });
// What a program prints can hold the address, whole or in part, and so can the error of a parser that quotes it.
// Waiting mends the tunnel, not a T3 that speaks another language: such an answer is `final`.
const parsed = (what, text) => {
  try {
    return JSON.parse(text);
  } catch {
    throw Object.assign(new Error(`${what} did not answer with JSON`), { final: what.startsWith("t3 ") });
  }
};
const secrets = new Set();
const keep = (...values) => { for (const value of values) if (value.length >= 6) secrets.add(value); };
// The cause of a failure as a person may read it: what the program said, or else the message, without the address and
// without a token of this environment.
const causeOf = (error) => forPeople(hide((error.what ? `${error.what}: ` : "") + (error.stderr?.trim() || error.stdout?.trim() || error.message.split("\n")[0]) + (error.tried ?? ""), [...secrets], "[address of the hook]"));

// T3 prints the path of a hook, and the public start of its address only for a scheduled task. That start ends with the
// end of the tunnel's name, which T3 logs at each connection; the log before holds it when this one is just begun.
const address = () => {
  const hook = parsed("t3 workflow hooks", run("t3", ["workflow", "hooks", "--json"])).find((h) => h.workflow === "github-comment");
  if (!hook) throw new Error("T3 has no workflow github-comment: run install.sh of t3-workflows and restart the server");
  keep(hook.path, hook.path.split("/").at(-1));
  const { relayUrl } = parsed("t3 connect status", run("t3", ["connect", "status", "--json"]));
  const log = t3Path("userdata/logs/relay-client.ndjson");
  const lines = [`${log}.1`, log].filter(existsSync).map((file) => readFileSync(file, "utf8")).join("");
  const key = [...lines.matchAll(/"tunnelName":"[^"]*-([0-9a-f]{16})"/g)].at(-1)?.[1];
  if (!key) throw new Error("T3 Connect has had no tunnel here: run `t3 connect`");
  const url = hook.path.replace("/api/hooks", `${relayUrl.replace(/\/+$/, "")}/v1/hooks/${key}`);
  keep(url, key);
  return url;
};
// The address once a request to it reaches this server: only a run it started says so.
const reached = async () => {
  const url = address();
  const response = await fetch(url, { method: "POST", headers: { "x-github-event": "ping" }, body: "{}", signal: AbortSignal.timeout(20_000) });
  if (!parsed("The hook", await response.text()).runId) throw new Error(`the hook's address answers ${response.status}: see \`t3 connect status\``);
  return url;
};
const waited = async (until) => {
  for (;;) {
    try {
      return await reached();
    } catch (error) {
      if (error.final || Date.now() > until) throw error;
      await setTimeout(1000);
    }
  }
};

const connect = async (repo, path, url) => {
  const origin = nameOf(run("git", ["remote", "get-url", "origin"], { cwd: realpathSync(path) }));
  if (origin.toLowerCase() !== repo) throw new Error(`${path} is a checkout of ${origin}`);
  const look = async () => {
    const said = await retried(async () => run("gh", ["api", "--paginate", "--slurp", `repos/${repo}/hooks?per_page=100`])).catch((error) => {
      throw Object.assign(error, { what: `The webhooks of ${repo}`, tried: / \(after \d+ attempts\)$/.exec(error.message)?.[0] });
    });
    return parsed("gh api", said).flat().filter((h) => h.config.url?.includes(OURS));
  };
  const ours = await look();
  const old = ours.find((h) => h.config.url === url) ?? ours[0];
  const hook = { active: true, events: ["issue_comment"], config: { url, content_type: "json" } };
  const heard = (h) => h.events.some((event) => ["issue_comment", "*"].includes(event));
  const works = (h) => h.active && heard(h) && h.config.content_type === "json";
  try {
    run("gh", ["api", "--method", old ? "PATCH" : "POST", `repos/${repo}/hooks${old ? `/${old.id}` : ""}`, "--input", "-"], { input: JSON.stringify(hook) });
  } catch (error) {
    // GitHub can have taken a request whose answer got lost.
    const lost = pauseAfter(1, causeOf(error)) !== undefined;
    const now = lost && await look().catch(() => { throw Object.assign(error, { what: `Nobody can tell whether GitHub has taken the webhook of ${repo}. Run this again` }); });
    if (!now || !now.some((h) => h.config.url === url && works(h))) throw error;
  }
  const others = ours.filter((h) => h !== old && h.active && heard(h));
  return (!old ? "connected" : old.config.url === url ? (works(old) ? "connected already" : "connected again, since this webhook was off, got no comments, or sent no JSON") : "connected anew, in place of an older address") +
    (others.length ? `. GitHub still reports each comment to ${others.length} more of these webhooks. Delete those you no longer need at https://github.com/${repo}/settings/hooks: ${others.map(({ id }) => id).join(", ")}` : "");
};

const USAGE = `Connects the repositories under [commands.repositories] in ${settingsPath()} to this T3 server. It takes no arguments.`;
try {
  if (parseArgs({ options: { help: { type: "boolean", short: "h" } } }).values.help) {
    console.log(USAGE);
    process.exit(0);
  }
} catch (error) {
  console.error(`${error.message.split("\n")[0]}\n${USAGE}`);
  process.exit(2);
}

try {
  const { commands: { repositories } } = await loadSettings();
  const names = Object.entries(repositories);
  if (!names.length) throw new Error(`No repository to connect: name one under [commands.repositories] in ${settingsPath()}`);
  const url = await waited(Date.now() + WAIT);
  for (const [repo, path] of names) {
    try {
      console.log(`${repo}: ${await connect(repo, path, url)}`);
    } catch (error) {
      process.exitCode = 1;
      console.error(
        `${repo}: not connected: ${causeOf(error)}\n` +
          "  A webhook takes an admin of the repository. Its owner makes a token (https://github.com/settings/tokens/new?scopes=admin:repo_hook)\n" +
          "  and runs this script with it in GH_TOKEN.",
      );
    }
  }
} catch (error) {
  process.exitCode = 1;
  console.error(causeOf(error));
}
