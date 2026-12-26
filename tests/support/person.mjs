// A person who changes a checkout while a run is at work there, right before one of its steps.
import { renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { git } from "./runtime.mjs";

// Notes the name of each step in `names` as it is asked for, before `act(name)`. Gives the way to end that.
export const watchSteps = (names, act = () => {}) => {
  const { step } = T3;
  const watch = (go) => (name, ...rest) => Effect.flatMap(Effect.sync(() => {
    names.push(name);
    act(name);
  }), () => go(name, ...rest));
  T3.step = Object.assign(watch(step), { try: watch(step.try) });
  return () => { T3.step = step; };
};
// Of the steps of a run, those before which the `nth` of `all` scenarios changes something. Together these scenarios see every step,
// and by the seed of the tests each sees others the next time.
export const shareOf = (steps, nth, all) => steps.filter((_, i) => (i + nth + Number(process.env.TEST_SEED ?? 0)) % all === 0);
// What a person can do to a checkout `path` that stands on `branch`: each with the way back.
export const personal = {
  "writes a file": [(path) => writeFileSync(join(path, "mine"), "notes"), (path) => rmSync(join(path, "mine"))],
  commits: [(path) => git(path, "commit", "--allow-empty", "-qm", "personal"), (path) => git(path, "reset", "-q", "--soft", "HEAD~")],
  "switches the branch": [(path) => git(path, "switch", "-qc", "personal"), (path, branch) => git(path, "switch", "-q", branch)],
  "edits its settings": [(path) => {
    writeFileSync(join(path, "mise.toml"), "[env]\nCI_BUDGET_SECONDS = 1\n");
    writeFileSync(join(path, "t3.json"), JSON.stringify({ scripts: ["ci", "stack-up", "stack-down"].map((name) => ({ name, command: "true" })) }));
  }, (path) => {
    rmSync(join(path, "mise.toml"));
    git(path, "restore", "t3.json");
  }],
  "moves it away": [(path) => renameSync(path, `${path}.away`), (path) => renameSync(`${path}.away`, path)],
};
// The server stops right after the work of the step `name`, before it has the result. Whoever looks later comes a minute after that.
// `pass()` plays the run until its end or that stop. Gives what the run said in the pass after it, with no person there.
export const stopAfter = async (t, history, name, pass) => {
  const { step, agent } = T3, { now } = Date;
  let over = false;
  const stop = () => {
    Object.assign(T3, { step, agent });
    history.journal.delete(name);
    throw new Error(`stopped after ${name}`);
  };
  const watch = (go) => (at, ...rest) => Effect.flatMap(Effect.sync(() => { if (over) stop(); }), () =>
    Effect.map(go(at, ...rest), (value) => { over ||= at === name; return value; }));
  T3.step = Object.assign(watch(step), { try: watch(step.try) });
  T3.agent = { ...agent, try: watch(agent.try) };
  const first = await pass().then(() => { Object.assign(T3, { step, agent }); history.journal.delete(name); }, ({ message }) => message);
  if (!over) return `never came to ${name}: ${first}`;
  const late = t.mock.method(Date, "now", () => now() + 60_000);
  return pass().finally(() => late.mock.restore());
};
