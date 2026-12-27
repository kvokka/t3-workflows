// The full CI of a project and the checks a coder asks for, run for real in a temporary repository. The tests cover the
// budgets and the gate they take, the result they leave, and which one can count.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, beforeEach, test } from "node:test";
import { setTimeout } from "node:timers/promises";
import { CRASH, provenTo, sandbox } from "../support/repos.mjs";
import { commands, records, replay } from "../support/runtime.mjs";

const { runFiles } = await import("../../workflows/src/engine/files.mjs");
const { tree } = await import("../../workflows/src/git/tree.mjs");
const { budgetsOf, checkedGate, checksOf, ciOf, ciOfProject } = await import("../../workflows/src/ci/ci.mjs");
const { recheck } = await import("../../workflows/src/ci/final.mjs");
const { finalGate } = await import("../../workflows/src/program/completion.mjs");
const { dir: root, repo, cleanup } = sandbox("review-loop-ci");
const path = process.env.PATH;
after(() => {
  process.env.PATH = path;
  cleanup();
});
process.env.PATH = `${root}:${path}`;
let worktree, options, made = 0; // the repository of the test, on the branch `main`
beforeEach(() => {
  records.clear();
  worktree = repo(`paint-${++made}`, { files: { fixture: "baseline" } });
  options = { logs: join(root, "logs"), setup: { worktree, branch: "main" }, budgets: { ci: 30 }, run: "paint" };
});
const git = (...args) => execFileSync("git", args, { cwd: worktree, encoding: "utf8", stdio: "pipe" }).trim();
const head = () => git("rev-parse", "HEAD");
const write = (file, text) => writeFileSync(join(worktree, file), text);
// A command of the machine, played for one test.
const tool = (t, name, body) => {
  writeFileSync(join(root, name), "#!/bin/sh\n" + body, { mode: 0o755 });
  t.after(() => rmSync(join(root, name)));
};
const commitGate = (source) => {
  write("t3.json", typeof source === "string" ? source : JSON.stringify({ scripts: source }));
  git("add", "t3.json");
  git("commit", "-qm", "test: configure scripts");
};
const gateOf = (source) => {
  commitGate(source);
  return ciOfProject(worktree, head()).run();
};
let round = 0; // each is another script of the run
const ciWith = (ci) => ciOf(++round, { ...options, ci }).run();

test("the budgets of a loop come from the mise.toml of its commit, and one that cannot be read is an error", async () => {
  const budgets = (text) => {
    if (text) {
      write("mise.toml", text);
      git("add", "mise.toml");
      git("commit", "-qm", "test: set budgets");
    }
    return budgetsOf(worktree, head()).run();
  };
  assert.deepEqual(await budgets(), { ci: 300, test: 20 });
  assert.deepEqual(await budgets('[env]\nCI_BUDGET_SECONDS = "900"\nTEST_BUDGET_SECONDS = { default = 5 }\n'), { ci: 900, test: 5 });
  await assert.rejects(budgets('[env]\nCI_BUDGET_SECONDS = "soon"\n'), /CI_BUDGET_SECONDS must be a positive.*mise\.toml/);
  await assert.rejects(budgets("[env\n"), /mise\.toml does not parse/);
});

test("the gate of a project is its one committed script named ci, with a command and no run on worktree creation", async () => {
  await assert.rejects(gateOf([]), /no script named ci.*pass "ci"/);
  await assert.rejects(gateOf("{"), /No CI command.*JSON.*pass "ci"/);
  const gate = { name: "ci", command: "make check" };
  assert.equal(await gateOf([gate]), "make check");
  for (const scripts of [
    [gate, gate], [{ ...gate, command: "  " }], [{ ...gate, runOnWorktreeCreate: true }], [{ ...gate, runOnWorktreeCreate: "false" }],
  ]) await assert.rejects(gateOf(scripts), /duplicate script|nonblank command|worktree creation|boolean/);
});

test("a gate that differs in the working files from the tested head is refused", async () => {
  commitGate([{ name: "ci", command: "make check" }]);
  write("t3.json", JSON.stringify({ scripts: [{ name: "ci", command: "true" }] }));
  await assert.rejects(ciOfProject(worktree, head()).run(), /Working files differ.*t3.json\)\. Restore that file\.$/);
});

test("CI on a clean commit keeps its branch, head and log, and a log that is gone is reported as unreadable", async (t) => {
  tool(t, "tail", 'echo "$2" > "$HOME/read-size"; PATH="${PATH#*:}" exec tail "$@"');
  const result = await ciWith('test -z "$(git status --porcelain)" && echo "test passed"');
  assert.deepEqual([result.code, result.stable, result.branch, result.head], [0, true, "main", head()]);
  assert.equal(readFileSync(result.log, "utf8"), "test passed\n");
  assert.equal(readFileSync(join(root, "read-size"), "utf8"), "1\n");
  const lost = await ciWith('rm "$0"');
  assert.equal(lost.unreadable, true);
  assert.match(lost.excerpt, /tail exited 1:.*No such file/);
});

test("CI that overwrites or stages a tracked file is unstable, and no exit status makes the loop commit it", async () => {
  const before = head();
  for (const command of ["printf partial >fixture; exit 9", "printf partial >fixture; git add fixture", "printf partial >fixture"]) {
    const failed = await ciWith(command);
    assert.equal(failed.code, command.endsWith("9") ? 9 : 0);
    assert.equal(failed.stable, false);
    assert.equal(head(), before);
    assert.match(failed.excerpt, /fixture/);
    assert.equal(git("show", "HEAD:fixture"), "baseline");
    assert.equal(readFileSync(join(worktree, "fixture"), "utf8"), "partial");
    git("restore", "--staged", "--worktree", "fixture");
  }
});

test("an untracked file the project hides, a dirty tree, a commit by CI and a switch of the branch each make the cycle unstable", async () => {
  git("config", "status.showUntrackedFiles", "no");
  assert.equal((await ciWith("touch unexpected")).stable, false);
  rmSync(join(worktree, "unexpected"));
  write("fixture", "dirty\n");
  assert.equal((await ciWith("true")).stable, false);
  git("restore", "fixture");
  const before = head();
  for (const command of ["git commit --allow-empty -qm moved", "git switch -qc same-head"]) {
    const moved = await ciWith(command);
    assert.deepEqual([moved.stable, moved.head, moved.branch], [false, before, "main"]);
    git("reset", "-q", "--hard", before);
  }
});

test("a script that somebody kills did not reach its limit", async () => {
  for (const command of ["kill -9 $PPID", "kill -9 $$", CRASH]) {
    const { code, timedOut } = await ciWith(command);
    assert.deepEqual([code, timedOut], [137, false], command);
  }
});

test("a script that has to wait for a place begins only where the checkout is still as the run saw it", async () => {
  const at = await tree(worktree).run();
  const places = runFiles("project-ci");
  mkdirSync(places, { recursive: true });
  const free = () => { try { execFileSync("flock", ["-n", worktree, "true"]); return true; } catch { return false; } };
  for (const [change, back] of [
    [() => write("personal", "mine"), () => rmSync(join(worktree, "personal"))],
    [() => git("commit", "--allow-empty", "-qm", "docs: mine"), () => git("reset", "-q", "--soft", at.head)],
  ]) {
    const held = [0, 1].map((n) => spawn("flock", [join(places, String(n)), "sh", "-c", "echo held; read -r _"], { stdio: ["pipe", "pipe", "inherit"] }));
    await Promise.all(held.map((one) => once(one.stdout, "data")));
    const run = () => ciOf(30, { ...options, setup: { worktree, branch: "main" }, at, ci: "echo ran > output" }).run();
    const running = assert.rejects(run(), /paint-\d+ changed while a command waited for its turn\. Move your work away/);
    while (free()) await setTimeout(10);
    change();
    for (const one of held) one.stdin.end();
    await running;
    assert.ok(!existsSync(join(worktree, "output")));
    // The script never began, so its next attempt needs the state of before as well.
    await assert.rejects(run(), /^Error: Expected a clean main in/);
    back();
    assert.equal((await run()).left.dirty, 1);
    rmSync(join(worktree, "output"));
    records.clear();
  }
});

test("a test that failed is told though many that passed have such a word in their names", async () => {
  for (const line of ["not ok 1 - adds tax", "not ok 1 - an import ends ok", "ERROR tests/test_csv.py - ImportError: no csv"]) {
    const ci = await ciWith(`echo "${line}"; for i in $(seq 60); do echo "ok $i - retries failed request $i"; done; seq 3000; exit 1`);
    assert.match(ci.excerpt, new RegExp(`^${line}\\n(?:ok \\d+ - retries failed request \\d+\\n){39}\\nThe end of the log:`, "m"));
  }
});

test("a check of a coder does not run again for the sake of a later one, which begins only in the worktree that the one before left", async () => {
  const at = await tree(worktree).run();
  const log = join(root, "first");
  const asked = [`echo ran >> ${log}`, "echo generated > output"].map((command) => ({ command, why: "try" }));
  const { step } = T3;
  const history = replay();
  const checks = () => history.run(checksOf(1, asked, { ...options, at }));
  records.set = (key, value) => {
    if (key.endsWith("check-1-2")) throw new Error("store unavailable");
    return Map.prototype.set.call(records, key, value);
  };
  try {
    await assert.rejects(checks(), /store unavailable/);
  } finally {
    delete records.set;
  }
  write("output", "personal");
  await assert.rejects(checks(), /with 1 uncommitted paths/);
  rmSync(join(worktree, "output"));
  const [, second] = await checks();
  T3.step = step;
  assert.deepEqual([second.left.dirty, readFileSync(log, "utf8")], [1, "ran\n"]);
});

test("a requested check keeps its exit code, log and head, the fourth of a session is skipped, and one that commits is unstable", async () => {
  const requests = ["exit 124", "exit 137", 'rm "$0"', "touch unexpected"].map((command) => ({ command, why: command }));
  const [first, second, missing, skipped] = await checksOf(1, requests, { ...options, at: await tree(worktree).run() }).run();
  assert.deepEqual([first.code, second.code], [124, 137]);
  assert.equal(first.timedOut, false);
  assert.equal(second.timedOut, false);
  assert.equal(missing.unreadable, true);
  assert.ok(missing.excerpt.includes(missing.log));
  assert.match(missing.excerpt, /tail exited 1:.*No such file/);
  assert.match(skipped.skipped, /3 runs per session/);
  assert.equal(skipped.command, "touch unexpected");
  assert.equal(git("status", "--porcelain"), "");
  assert.equal(first.head, head());
  assert.equal(first.stable, true);

  const [changed, next] = await checksOf(2, [
    { command: "git commit --allow-empty -qm changed", why: "checkout moved" },
    { command: "true", why: "another revision" },
  ], { ...options, setup: { ...options.setup, base: head() }, at: await tree(worktree).run() }).run();
  assert.equal(changed.head, first.head);
  assert.equal(changed.stable, false);
  assert.notEqual(next.head, changed.head);
  assert.equal(next.stable, true);
});

const program = "program/a";
test("the last CI of an epic and of a program begins only in the clean checkout at the commit it is for, whenever a person writes there", async (t) => {
  t.after(() => { commands.on = null; });
  git("switch", "-qc", program);
  commitGate([{ name: "ci", command: "printf generated > fixture" }]);
  provenTo(worktree, program);
  const at = head();
  const gates = {
    epic: () => recheck({ id: "final" }, program, { repo: "platform", worktree, head: at, creator: program }).run().then(({ failed }) => failed),
    program: () => finalGate({
      branch: program, input: { project: worktree }, run: { id: "final" }, setup: { worktree, repos: {}, places: { platform: worktree }, bases: { platform: at } },
    }, { heads: { platform: at } }, "goal-ci").run(),
  };
  for (const [name, gate] of Object.entries(gates))
    for (let moment = 1; ; moment++) {
      let moments = 0, written = false, ran = false;
      commands.on = (file, args) => {
        const script = args.includes("printf generated > fixture");
        if (!(file === "git" && args.includes("--porcelain=v2")) && !script) return;
        // Whoever writes after the script has a file of their own there, and the run says so.
        if (++moments === moment && !ran) write("fixture", "mine"), written = true;
        ran ||= script;
      };
      const said = await gate().then((result) => typeof result === "string" ? result : result.reason, ({ message }) => message);
      assert.ok(said);
      if (!written) {
        assert.ok(moment > 3 && ran, name);
        git("restore", "fixture");
        break;
      }
      assert.equal(readFileSync(join(worktree, "fixture"), "utf8"), "mine", `${name}, moment ${moment}: ${said}`);
      git("restore", "fixture");
    }
});

test("the last CI has the time that its commit gives", async () => {
  git("switch", "-qc", program);
  write("mise.toml", "[env]\nCI_BUDGET_SECONDS = 1\n");
  git("add", "mise.toml");
  commitGate([{ name: "ci", command: "sleep 9" }]);
  provenTo(worktree, program);
  const began = Date.now();
  const { failed } = await recheck({ id: "timed" }, program, { repo: "platform", worktree, head: head(), creator: program }).run();
  assert.match(failed, /failed CI/);
  assert.ok(Date.now() - began < 8000);
});

test("a change that somebody made after the last CI of an epic and of a program goes away by the advice of its error, and no run takes it for its own", async (t) => {
  t.after(() => { commands.on = null; });
  git("switch", "-qc", program);
  commitGate([{ name: "ci", command: "true" }]);
  provenTo(worktree, program);
  const at = head();
  const gates = {
    epic: (id) => recheck({ id }, program, { repo: "platform", worktree, head: at, creator: program }).run().then(({ failed }) => failed || "passed"),
    program: (id) => finalGate({ branch: program, input: { project: worktree }, run: { id }, setup: { worktree, repos: {}, places: { platform: worktree }, bases: { platform: at } } },
      { heads: { platform: at } }, "goal-ci").run().then(({ outcome, reason }) => outcome === "done" ? "passed" : `returned: ${reason}`),
  };
  for (const [name, gate] of Object.entries(gates)) {
    // `late(id)`: the run looks six seconds after its script, and by then a person has written there.
    const late = (id) => {
      const logs = join(runFiles(id), "ci", "platform");
      commands.on = (file, args) => {
        if (file !== "git" || !args.includes("--porcelain=v2") || !existsSync(logs)) return;
        const log = readdirSync(logs).map((folder) => join(logs, folder, "ci.log")).find((path) => existsSync(`${path}.ended`));
        if (!log) return;
        const then = new Date(Date.now() - 6000);
        utimesSync(`${log}.ended`, then, then);
        write("fixture", "mine");
        commands.on = null;
      };
      return gate(id).catch(({ message }) => message);
    };
    const said = await late(`${name}-one`);
    assert.match(said, new RegExp(`^A script in \\S+ ended at \\S+, and fixture in \\S+ is newer\\. Move your work away, then run t3 workflow resume ${name}-one$`));
    assert.equal(readFileSync(join(worktree, "fixture"), "utf8"), "mine");
    assert.match(await gate(`${name}-one`).catch(({ message }) => message), /^A script in \S+ ended at \S+, and fixture in \S+ is newer\. Move your work away/);
    git("restore", "fixture");
    assert.match(await late(`${name}-two`), new RegExp(`Move your work away, then run t3 workflow resume ${name}-two$`));
    git("restore", "fixture");
    assert.equal(await gate(`${name}-one`), "passed");
    assert.deepEqual([...records.keys()].filter((key) => key.startsWith("accepted/")), []);
    records.clear();
  }
});

test("the last CI of an epic and of a program runs once, also where the server had gone before its end, and what it left is its own", async () => {
  git("switch", "-qc", program);
  const runs = join(root, "last-runs");
  commitGate([{ name: "ci", command: `echo run >>'${runs}'; echo report >report; test "$(grep -c '' '${runs}')" -gt 1 || exit 42` }]);
  provenTo(worktree, program);
  const at = head();
  const gates = {
    epic: (id) => recheck({ id }, program, { repo: "platform", worktree, head: at, creator: program }).run().then(({ failed, left }) => [failed, left.dirty]),
    program: (id) => finalGate({ branch: program, input: { project: worktree }, run: { id }, setup: { worktree, repos: {}, places: { platform: worktree }, bases: { platform: at } } },
      { heads: { platform: at } }, "goal-ci").run().then(({ reason, left }) => [reason, left.dirty]),
  };
  for (const [name, gate] of Object.entries(gates)) for (const seen of [true, false]) {
    writeFileSync(runs, "");
    for (let i = 0; i < 2; i++) {
      const [failed, dirty] = await gate(name);
      assert.match(failed, /exit 42/, name);
      assert.equal(dirty, 1);
      if (seen && !i) {
        // What a person writes there since has no place in the run, so its error has no command to accept that.
        write("fixture", "mine");
        const said = await gate(name).then(JSON.stringify, ({ message }) => message);
        assert.match(said, /found program\/a at \w+ with 2 uncommitted paths\. Move your work away, then run t3 workflow resume \w+$/);
        git("restore", "fixture");
      }
      if (!seen) for (const [key, { logs, first }] of records) if (key.startsWith("scripts/")) records.set(key, { logs, first, at: first });
    }
    assert.equal(readFileSync(runs, "utf8"), "run\n");
    rmSync(join(worktree, "report"));
    records.clear();
  }
});

test("the last CI that a lost server had left at work is waited for, and what it leaves is its own", async () => {
  git("switch", "-qc", program);
  const [runs, over] = ["still-runs", "still-over"].map((name) => join(root, name));
  commitGate([{ name: "ci", command: `echo run >>'${runs}'; echo half >report; while ! test -e '${over}'; do sleep .02; done` }]);
  provenTo(worktree, program);
  const gate = () => recheck({ id: "still" }, program, { repo: "platform", worktree, head: head(), creator: program }).run().then(({ failed, left }) => [failed, left.dirty]);
  const first = gate();
  while (!existsSync(join(worktree, "report"))) await setTimeout(10);
  const second = gate();
  await setTimeout(200);
  writeFileSync(over, "");
  for (const [failed, dirty] of await Promise.all([first, second])) assert.deepEqual([/failed CI/.test(failed), dirty], [true, 1]);
  assert.equal(readFileSync(runs, "utf8"), "run\n");
});

test("a script that never began, as the store or its shell failed, says nothing about the files that are there later", async (t) => {
  git("switch", "-qc", program);
  commitGate([{ name: "ci", command: "echo generated > output" }]);
  const at = await tree(worktree).run();
  const ci = () => ciOf(1, { ...options, setup: { worktree, branch: program }, at, project: true }).run();
  const { set } = records;
  records.set = () => { throw new Error("store unavailable"); };
  try {
    await assert.rejects(ci(), /store unavailable/);
  } finally {
    delete records.set;
  }
  assert.equal(records.set, set);
  const refusing = join(root, "flock");
  writeFileSync(refusing, "#!/bin/sh\necho no locks >&2\nexit 1", { mode: 0o755 });
  t.after(() => rmSync(refusing, { force: true }));
  await assert.rejects(ci(), /Could not run the script in .*no locks/);
  rmSync(refusing);
  write("output", "personal");
  await assert.rejects(ci(), /Expected a clean program\/a in .*with 1 uncommitted paths/);
  assert.equal(readFileSync(join(worktree, "output"), "utf8"), "personal");
});

test("no script begins in another worktree that took the place of its own while it waited for its turn", async (t) => {
  t.after(() => { commands.on = null; });
  git("switch", "-qc", program);
  commitGate([{ name: "ci", command: "touch ../ran" }]);
  provenTo(worktree, program);
  const at = await tree(worktree).run();
  for (const run of [
    () => recheck({ id: "final" }, program, { repo: "platform", worktree, head: at.head, creator: program }).run(),
    () => ciOf(60, { ...options, setup: { worktree, branch: program, creator: program }, at, ci: "touch ../ran" }).run(),
  ]) {
    commands.on = (file, args) => {
      if (!args.includes("touch ../ran")) return;
      renameSync(worktree, `${worktree}-own`);
      execFileSync("git", ["clone", "-qb", program, `${worktree}-own`, worktree], { stdio: "pipe" });
    };
    await assert.rejects(run(), /Another worktree took the place of \S+ while a command waited for its turn/);
    commands.on = null;
    assert.ok(!existsSync(join(worktree, "../ran")));
    rmSync(worktree, { recursive: true });
    renameSync(`${worktree}-own`, worktree);
  }
});

test("a green build leaves no proof, and a result recorded for the same commit on another branch is not used", async () => {
  const milestone = "milestone/a-m1";
  git("switch", "-qc", program);
  git("switch", "-qc", milestone);
  commitGate([{ name: "ci", command: `test "$(git branch --show-current)" = "${milestone}"` }]);
  const checked = await ciOf(1, { ...options, project: true, setup: { worktree, branch: milestone } }).run();
  assert.equal(checked.code, 0);
  assert.equal(await checkedGate(worktree, milestone).get.run(), null);
  await checkedGate(worktree, "program/other").set({ head: checked.head, ci: checked.ci, log: checked.log }).run();
  git("switch", "-q", program);
  git("merge", "-q", "--ff-only", milestone);
  provenTo(worktree, program);
  const heads = { platform: checked.head };
  const final = await finalGate({
    branch: program, input: { project: worktree }, run: { id: "final" }, setup: { worktree, repos: {}, places: { platform: worktree }, bases: heads },
  }, { heads }, "goal-ci").run();
  assert.equal(final.outcome, "failed");
  assert.match(final.reason, /platform CI.*failed .*exit 1/);
});

test("green CI of a program's branch leaves a proof for its commit and command, which the next run of CI there drops unless it passes too", async () => {
  git("switch", "-qc", program);
  commitGate([{ name: "ci", command: 'test ! -e "$HOME/red"' }]);
  const check = () => ciOf(++round, { ...options, project: true, setup: { worktree, branch: program } }).run();
  const { ci, log } = await check();
  const proof = checkedGate(worktree, program);
  assert.deepEqual((await proof.get.run()).value, { ci, head: head(), log });
  writeFileSync(join(root, "red"), "");
  try {
    assert.equal((await check()).code, 1);
  } finally {
    rmSync(join(root, "red"));
  }
  assert.equal(await proof.get.run(), null);
});

test("a timeout is told by the signal of timeout, outside the command's log, also when the duration rounds to zero", async (t) => {
  tool(t, "timeout", 'printf partial >fixture; echo "timeout: sending signal TERM" >&2; exit 124');
  const stopped = await ciWith("true");
  assert.equal(stopped.timedOut, true);
  assert.equal(git("show", "HEAD:fixture"), "baseline");
  assert.equal(readFileSync(join(worktree, "fixture"), "utf8"), "partial");
});
