// The scene of a checkout that the builds of a milestone left: a repository on the branch of its program, for the tests of tests/program/left and
// tests/program/home.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after } from "node:test";
import { startedBy } from "./records.mjs";
import { provenTo, sandbox } from "./repos.mjs";
import { git, records } from "./runtime.mjs";

const { keptKey } = await import("../../workflows/src/loop/continue.mjs");
const { leftOf } = await import("../../workflows/src/program/left.mjs");
const { begunFor } = await import("../../workflows/src/sessions/brief.mjs");

const folders = [];
after(() => folders.forEach((cleanup) => cleanup()));
export const program = "program/p";
// A repository on the program's branch, whose owner hides untracked files from the status. `stood(run, history, more)`:
// what a loop kept when it ended. `left(attempts)`: what the run that goes on is told, null for nothing.
export const store = () => {
  records.clear();
  const { dir, repo, cleanup } = sandbox("program-left");
  folders.push(cleanup);
  const path = repo("store", { branch: program, files: { f: "merged" }, origin: true });
  provenTo(path, program);
  const at = (...args) => git(path, ...args);
  at("config", "status.showUntrackedFiles", "no");
  const loops = [];
  T3.runs = ({ keyPrefix }) => Effect.succeed(loops.filter((r) => r.key.startsWith(keyPrefix)));
  const kept = { worktree: path, branch: program, base: at("rev-parse", "HEAD"), common: join(path, ".git"),
    task: "build", feedback: "", gaps: [], answers: [], evidence: [], round: 1 };
  return {
    dir, path, git: at,
    file: () => readFileSync(join(path, "f"), "utf8"),
    write: (file, text) => writeFileSync(join(path, file), text),
    // The branch `name` with one commit of its own, left for the program's branch again.
    branch: (name, text) => {
      at("switch", "-qc", name);
      writeFileSync(join(path, "f"), text);
      at("commit", "-qam", text);
      at("switch", "-q", program);
    },
    stood: (run, history, more) => { loops.push(run); records.set(keptKey(run.id), { ...kept, history, ...more }); if (run.by) startedBy(run.by, run); },
    left: async (attempts) => {
      const found = await leftOf({ platform: path }, program, attempts, "resume", "setup").run();
      return found && begunFor(found);
    },
  };
};
