// `gh` on the trial's PATH: GitHub as lib/test-github.mjs plays it, for the repository `o/<name>` of the origin of the
// folder it is called in. Issues, comments and pull requests of all repositories live in one file under the trial's
// HOME, which the caller locks. A call the fake does not know is recorded there too and fails.
import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { basename } from "node:path";
import { commands } from "../lib/test-runtime.mjs";
import { fakeGitHub } from "../lib/test-github.mjs";

const store = process.env.HOME + "/github.json";
const args = process.argv.slice(2);
const cwd = process.cwd();
try {
  const origin = execFileSync("git", ["remote", "get-url", "origin"], { cwd, encoding: "utf8", stdio: "pipe" }).trim();
  const hub = fakeGitHub("https://github.com/o/" + basename(origin, ".git"));
  const saved = JSON.parse(readFileSync(store, "utf8") || "{}");
  for (const issue of saved.issues ?? []) hub.written.push(...hub.issue(issue.url, issue).comments);
  hub.pulls.push(...saved.pulls ?? []);
  const reply = commands.gh(args, { cwd });
  if (hub.issues.has(undefined)) throw new Error("a query the fake does not know");
  writeFileSync(store, JSON.stringify({ issues: [...hub.issues.values()], pulls: hub.pulls }));
  console.log(typeof reply === "string" ? reply : JSON.stringify(reply));
} catch (error) {
  const said = `gh ${args.join(" ").slice(0, 300)} in ${cwd}: ${error.message.split("\n")[0]}`;
  appendFileSync(process.env.HOME + "/unexpected-gh", said + "\n");
  console.error(said);
  process.exit(1);
}
