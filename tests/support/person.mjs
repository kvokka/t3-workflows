// Takes a run through all its steps. A person changes its checkout before each of them, or nobody is there and the server stops after
// each of them.
import assert from "node:assert/strict";
import { renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { git } from "./runtime.mjs";

const plain = (name) => name.replace(/\/[0-9a-f]{8}$/, ""); // a step of one execution has its id in the name

// What a person can do to a checkout `path` that stands on `branch`: each with the way back.
export const personal = {
  "writes a file": [(path) => writeFileSync(join(path, "mine"), "notes"), (path) => rmSync(join(path, "mine"))],
  commits: [(path) => git(path, "commit", "--allow-empty", "-qm", "personal"), (path) => git(path, "reset", "-q", "--soft", "HEAD~")],
  "switches the branch": [(path) => git(path, "switch", "-qC", "personal"), (path, branch) => git(path, "switch", "-q", branch)],
  "edits its settings": [(path) => {
    writeFileSync(join(path, "mise.toml"), "[env]\nCI_BUDGET_SECONDS = 1\n");
    writeFileSync(join(path, "t3.json"), JSON.stringify({ scripts: ["ci", "stack-up", "stack-down"].map((name) => ({ name, command: "true" })) }));
  }, (path) => {
    rmSync(join(path, "mise.toml"));
    git(path, "restore", "t3.json");
  }],
  "moves it away": [(path) => renameSync(path, `${path}.away`), (path) => renameSync(`${path}.away`, path)],
};
// A person makes a change (`make`) right before a step, and takes it back (`undo`) once the run waits for them. `pass()` plays the run of
// `history` until its end or the next pause. So each step from after `first` through `last` meets such a change: at its own turn, or as
// one that no step before has noticed. What the run says in the end has to match `end`. Gives the names of these steps. `but`: the
// steps that nobody interferes with, since the first moments after a session count as that session's.
export const disturbEach = async (history, pass, [make, undo], [first, last], end, but = /\/(?:idle|left)$/) => {
  const { step } = T3;
  const met = new Set();
  let there, open = false;
  const meet = (name) => {
    if (history.journal.has(name)) return;
    if (open && !there && !met.has(plain(name)) && !but.test(name)) {
      there = name;
      make();
    }
    if (there) met.add(plain(name));
    if ([first, last].includes(name)) open = name === first;
  };
  const watch = (go) => (name, ...rest) => Effect.flatMap(Effect.sync(() => meet(name)), () => go(name, ...rest));
  T3.step = Object.assign(watch(step), { try: watch(step.try) });
  for (;;) {
    const said = await pass().catch(({ message }) => message);
    if (!there) {
      T3.step = step;
      assert.match(said, end);
      return met;
    }
    // What fails to stop a stand says the same without the last words.
    assert.match(said, /, then (?:run t3 workflow resume \w+(?:-\d+)?|resume the run)|did not stop: `true[^`]*` could not run: The folder \S+ is gone/, `before ${there}`);
    undo();
    there = undefined;
  }
};
// The server stops right after the work of each step, before it has the result, and goes on a minute later. `pass()` plays the run of
// `history` until its end or the next stop. What it says in the end has to match `end`. `but`: the steps without such a stop, as
// their names match it. Gives the steps it stopped after.
export const stopEach = async (t, history, pass, end, but = /^$/) => {
  const { step, agent } = T3, { now } = Date;
  const lost = [];
  let last;
  const watch = (go) => (name, ...rest) => Effect.flatMap(Effect.sync(() => {
    if (last) throw new Error(`stopped after ${last}`);
    return history.journal.has(name);
  }), (known) => Effect.map(go(name, ...rest), (value) => {
    if (!known && go !== agent.try && !but.test(name) && !lost.some((one) => plain(one) === plain(name))) last = name;
    return value;
  }));
  T3.step = Object.assign(watch(step), { try: watch(step.try) });
  T3.agent = { ...agent, try: watch(agent.try) };
  t.mock.method(Date, "now", () => now() + 60_000 * lost.length);
  for (;;) {
    const said = await pass().catch(({ message }) => message);
    if (!last) {
      assert.match(said, end, `The run went on after a stop after ${lost.at(-1)}`);
      return lost;
    }
    history.journal.delete(last);
    lost.push(last);
    last = undefined;
  }
};
