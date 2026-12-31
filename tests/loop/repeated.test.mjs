// A script of a loop whose step runs again: what the first one left is its own, and whatever somebody did since waits for them.
import assert from "node:assert/strict";
import { existsSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, beforeEach, test } from "node:test";
import { setTimeout } from "node:timers/promises";
import { wordKey } from "../support/records.mjs";
import { CRASH, MISE, sandbox, tasks } from "../support/repos.mjs";
import { commands, git as gitIn, NO_CONSENT, records } from "../support/runtime.mjs";

const { tree } = await import("../../src/git/tree.mjs");
const { checksOf, ciOf, ciOfProject, failureKey } = await import("../../src/ci/ci.mjs");
const { dir: root, repo, cleanup } = sandbox("review-loop-again");
after(cleanup);
let worktree, options, made = 0; // the repository of the test, on the branch `main`
beforeEach(() => {
  records.clear();
  worktree = repo(`paint-${++made}`, { files: { fixture: "baseline" } });
  options = { logs: join(root, "logs"), setup: { worktree, branch: "main" }, budgets: { ci: 30 }, run: "paint" };
});
const git = (...args) => gitIn(worktree, ...args);
const head = () => git("rev-parse", "HEAD");
const write = (file, text) => writeFileSync(join(worktree, file), text);
// The run stopped before it could look at what its scripts left.
const unseen = () => { for (const [key, { logs, first }] of records) if (key.startsWith("scripts/")) records.set(key, { logs, first, at: first }); };

// Git keeps the time of a move by whole seconds, so it can leave open where HEAD stood.
const MOVED = /A script in \S+ ended at \S+, and (?:HEAD in \S+ stood at \w+ then|Git does not show where HEAD in \S+ stood then).*\. Move your work away, then run t3 workflow resume paint/;

test("a script of a loop begins only in the worktree as the run left it, and once it has begun a repeated one takes the files it finds", async () => {
  const at = await tree(worktree).run();
  const scripts = [
    ["ci", () => ciOf(1, { ...options, at, ci: "echo generated > output" }).run()],
    ["checks", async () => (await checksOf(1, [{ command: "echo generated > output", why: "try" }], { ...options, at }).run())[0]],
  ];
  for (const [name, script] of scripts) {
    write("output", "personal");
    await assert.rejects(script(), /Expected a clean \S* ?in .*with 1 uncommitted paths/);
    assert.equal(readFileSync(join(worktree, "output"), "utf8"), "personal", name);
    rmSync(join(worktree, "output"));
    assert.equal((await script()).left.dirty, 1);
    // T3 lost the result of the script, whose file is there now.
    assert.equal((await script()).left.dirty, 1);
    rmSync(join(worktree, "output"));
  }
});

test("a repeated script takes no commit and no change that somebody made after the first one, whose own files it takes, whatever ended that", async () => {
  const at = await tree(worktree).run();
  const output = join(worktree, "output"), personal = join(worktree, "personal"), fixture = join(worktree, "fixture");
  const step = { ...options, budgets: { ci: 1 }, setup: { worktree, branch: "main" }, at };
  // `run(n, command)`: the step, whose result T3 loses. `end`: how the first script comes to its end, and the shell above it.
  for (const [n, [name, run, end]] of [
    ["ci", (n, ci) => ciOf(n, { ...step, ci }).run()],
    ["ci, killed", (n, ci) => ciOf(n, { ...step, ci }).run(), "kill -9 $PPID"],
    ["ci, over its time", (n, ci) => ciOf(n, { ...step, ci }).run(), "sleep 9"],
    ["ci without its log", (n, ci) => ciOf(n, { ...step, ci: `${ci}; rm "$0"` }).run()],
    ["ci, killed without its log", (n, ci) => ciOf(n, { ...step, ci: `rm -f "$0"; ${ci}` }).run(), "kill -9 $PPID"],
    ["check", (n, command) => checksOf(n, [{ command, why: "try" }], step).run()],
  ].entries()) {
    const command = `echo generated > output; printf generated > fixture${end ? `; test -e ../again || { touch ../again; ${end}; }` : ""}`;
    const again = () => run(n + 10, command);
    rmSync(join(worktree, "../again"), { force: true });
    await again();
    unseen();
    git("commit", "--allow-empty", "-qm", "docs: mine");
    await assert.rejects(again(), MOVED, name);
    git("reset", "-q", "--soft", at.head);
    await setTimeout(20); // the clock of a file system ticks every few milliseconds
    for (const file of [personal, fixture]) {
      writeFileSync(file, "mine");
      await assert.rejects(again(), /A script in \S+ ended at \S+, and (?:personal|fixture) in \S+ is newer\. Move your work away/, name);
      assert.equal(readFileSync(file, "utf8"), "mine", name);
      if (file === personal) rmSync(personal);
      else git("restore", "fixture");
    }
    // What the script left is its own, also when the next one never began or its result got lost as well.
    records.set = (...entry) => { Map.prototype.set.apply(records, entry); throw new Error("reply lost"); };
    await assert.rejects(again(), /reply lost/).finally(() => { delete records.set; });
    for (let more = 0; more < 2; more++) assert.equal([await again()].flat()[0].left.dirty, end?.startsWith("kill") ? 2 : 1, name); // they took back the edit of `fixture`
    rmSync(output);
    git("restore", "fixture");
  }
});

test("a script that ended does not run again when T3 loses its result, also where the server had gone before that, unless a signal had ended it", async () => {
  const at = await tree(worktree).run();
  const step = { ...options, budgets: { ci: 1 }, setup: { worktree, branch: "main" }, at };
  const runs = join(root, "counted");
  for (const gone of [false, true]) for (const [n, run] of [(n, ci) => ciOf(n, { ...step, ci }).run(), async (n, command) => (await checksOf(n, [{ command, why: "try" }], step).run())[0]].entries())
    for (let [i, [end, code, times]] of [["exit 7", 7, 1], ["exit 128", 128, 1], ["exit 0", 0, 1], ["sleep 9", null, 1], ["kill -9 $$", 137, 2]].entries()) {
      if (n && end === "sleep 9") continue; // a check has an hour
      writeFileSync(runs, "");
      const again = () => run(40 + 10 * n + i + (gone ? 100 : 0), `echo run >> '${runs}'; echo "bad header"; ${end}`);
      const first = await again();
      if (gone) unseen();
      const second = await again();
      // Nobody saw what a green one left behind.
      if (gone && code === 0) times = 2;
      assert.equal(readFileSync(runs, "utf8").split("run").length - 1, times, end);
      assert.deepEqual([second.code, second.timedOut, second.head, second.stable], [first.code, first.timedOut, first.head, first.stable]);
      if (code !== null) assert.equal(first.code, code);
      if (times === 1) assert.deepEqual([second.log, second.excerpt, second.seconds], [first.log, first.excerpt, first.seconds]);
    }
});

test("a red CI that leaves a file is the same failure whether T3 lost its result or not", async () => {
  const at = await tree(worktree).run();
  const step = { ...options, setup: { worktree, branch: "main" }, at };
  const go = (n) => ciOf(n, { ...step, ci: 'echo report >report; echo "error: no fonts"; exit 7' }).run();
  const first = await go(80);
  for (const gone of [false, true]) {
    if (gone) unseen();
    const again = await go(80);
    assert.equal(failureKey(again, again.left), failureKey(first, first.left));
  }
});

test("a script that ended beside what a cut attempt had left passes nothing, however often its step runs again", async () => {
  const at = await tree(worktree).run();
  const step = { ...options, setup: { worktree, branch: "main" }, at };
  for (const [n, run] of [(n, ci) => ciOf(n, { ...step, ci }).run(), async (n, command) => (await checksOf(n, [{ command, why: "try" }], step).run())[0]].entries())
    for (const code of [0, 7]) for (const gone of [false, true]) {
      records.clear();
      const go = async () => {
        const { code: ended, stable, left } = await run(110 + n, `test -e output || { echo draft >output; exit 137; }; cat output; rm output; exit ${code}`);
        return [ended, left.dirty, stable];
      };
      // With `gone` the server stops before it can note how each script left the worktree.
      if (gone) records.set = (key, value) => { if (value.over) throw new Error("the server stopped"); Map.prototype.set.call(records, key, value); };
      for (const first of [[137, 1, false], [code, 0, false]]) if (gone) await assert.rejects(go(), /the server stopped/); else assert.deepEqual(await go(), first);
      delete records.set;
      // Nobody can tell a green one from one that a person cleaned up after, unless the run saw its end. So that begins again.
      for (const next of gone && !code ? [[137, 1, false], [code, 0, false], [code, 0, false]] : [[code, 0, false], [code, 0, false]]) assert.deepEqual(await go(), next, `${n} ${code} ${gone}`);
      assert.equal(existsSync(join(worktree, "output")), false);
    }
});

test("a CI that left a file has not passed, whatever a person does with that file before the run goes on", async () => {
  const at = await tree(worktree).run();
  const step = { ...options, setup: { worktree, branch: "main" }, at };
  const go = () => ciOf(70, { ...step, ci: "echo generated > output" }).run();
  assert.deepEqual([(await go()).code, (await go()).stable], [0, false]);
  rmSync(join(worktree, "output"));
  const { message } = await go().then(assert.fail, (cause) => cause);
  records.set(/first run t3 workflow store set '(accepted\/paint\/\w+)' true$/.exec(message)[1], true);
  const { code, stable, left } = await go();
  assert.deepEqual([code, stable, left.dirty], [0, false, 0]);
});

test("a script that the server left at work is waited for, and its failure counts, also where the next attempt begins before its end", async () => {
  const at = await tree(worktree).run();
  const runs = join(root, "counted"), release = join(root, "release");
  const script = `echo run >>'${runs}'; echo report >report; while ! test -e '${release}'; do sleep .02; done; test "$(grep -c '' '${runs}')" -gt 1 || exit 7`;
  for (const [n, run] of [(n) => ciOf(n, { ...options, setup: { worktree, branch: "main" }, at, ci: script }).run(),
    async (n) => (await checksOf(n, [{ command: script, why: "try" }], { ...options, setup: { worktree, branch: "main" }, at }).run())[0]].entries()) {
    writeFileSync(runs, "");
    rmSync(release, { force: true });
    // The process of the first attempt gets no word of its end.
    records.set = (key, value) => { if (value.over) throw new Error("the server stopped"); Map.prototype.set.call(records, key, value); };
    const first = run(90 + n).then(assert.fail, ({ message }) => message);
    while (!readFileSync(runs, "utf8")) await setTimeout(5);
    const second = run(90 + n).catch(({ message }) => message);
    await setTimeout(50);
    writeFileSync(release, "");
    assert.equal(await first, "the server stopped");
    delete records.set;
    const said = await second;
    const { code, stable, left } = typeof said === "string" ? await run(90 + n) : said;
    assert.deepEqual([code, stable, left.dirty, readFileSync(runs, "utf8")], [7, false, 1, "run\n"]);
    // The loop after a cancelled one needs what this one saw as well.
    assert.equal(records.get(wordKey(worktree)).at.dirty, 1);
    rmSync(join(worktree, "report"));
  }
});

test("a script runs again where a person says that what lies there since its end belongs to the run", async () => {
  const at = await tree(worktree).run();
  const runs = join(root, "counted");
  writeFileSync(runs, "");
  const go = () => ciOf(80, { ...options, setup: { worktree, branch: "main" }, at, ci: `echo run >>'${runs}'; exit 7` }).run();
  await go();
  unseen();
  await setTimeout(20); // the clock of a file system ticks every few milliseconds
  write("notes", "mine");
  const { message } = await go().then(assert.fail, (cause) => cause);
  records.set(/first run t3 workflow store set '(accepted\/paint\/\w+)' true$/.exec(message)[1], true);
  assert.deepEqual([(await go()).code, readFileSync(runs, "utf8")], [7, "run\nrun\n"]);
});

test("where the end of a script went down with its shells, a person decides about what lies there, and a clean checkout needs no word", async () => {
  const at = await tree(worktree).run();
  const fixture = join(worktree, "fixture");
  const step = { ...options, setup: { worktree, branch: "main" }, at };
  const crash = (n) => ciOf(n, { ...step, ci: `test ! -e ../down || exit 0; touch ../down; ${CRASH}` }).run();
  for (let again = 0; again < 2; again++) assert.equal((await crash(19)).code, again ? 0 : 137);
  rmSync(join(worktree, "../down"));
  await crash(18);
  unseen();
  git("commit", "--allow-empty", "-qm", "docs: mine");
  await assert.rejects(crash(18), new RegExp(`Expected \\S+ on main at ${at.head} after a script, found main at ${head()}\\. Move your work away`));
  git("reset", "-q", "--soft", at.head);
  for (const [n, run] of [(n, ci) => ciOf(n, { ...step, ci }).run(), (n, command) => checksOf(n, [{ command, why: "try" }], step).run()].entries())
    for (const [i, theirs] of [false, true].entries()) {
      const again = () => run(20 + 2 * n + i, `printf generated > fixture; test -e ../down || { touch ../down; ${CRASH}; }`);
      records.clear();
      rmSync(join(worktree, "../down"), { force: true });
      // Also in the step that ran it, before the next script.
      await assert.rejects(again(), /was cut short/);
      if (theirs) writeFileSync(fixture, "mine");
      const said = await again().then(assert.fail, ({ message }) => message);
      const [, key] = /^A script in \S+ was cut short, so its 1 uncommitted paths can be of the script or of somebody else\. Move your work away, .* first run t3 workflow store set '(accepted\/paint\/\w+)' true$/.exec(said) ?? assert.fail(said);
      assert.equal(readFileSync(fixture, "utf8"), theirs ? "mine" : "generated");
      if (theirs) git("restore", "fixture");
      else records.set(key, true);
      assert.equal([await again()].flat()[0].left.dirty, 1);
      git("restore", "fixture");
    }
});

test("a script that goes to another commit passes nothing, also not for the attempt that finds that commit there", async () => {
  git("tag", "baseline");
  git("commit", "--allow-empty", "-qm", "feat: work");
  const at = await tree(worktree).run();
  const step = { ...options, at };
  for (const [n, script] of [(n) => ciOf(n, { ...step, ci: "git reset -q --hard baseline" }).run(), async (n) => (await checksOf(n, [{ command: "git reset -q --hard baseline", why: "try" }], step).run())[0]].entries())
    for (const again of [() => {}, unseen]) {
      records.clear();
      for (const attempt of [1, 2, 3]) {
        const said = await script(60 + n);
        assert.deepEqual([said.code, said.stable, said.head, said.left.head], [0, false, at.head, git("rev-parse", "baseline")], `${n} ${attempt}`);
        again();
      }
      git("reset", "-q", "--hard", at.head);
    }
});

test("a script passes nothing of a coder's unfinished work that it took away, also not for the attempt that finds a clean checkout", async () => {
  write("fixture", "half");
  const at = await tree(worktree).run();
  for (const again of [() => {}, unseen]) {
    records.clear();
    write("fixture", "half");
    for (let i = 0; i < 3; i++) {
      const { code, stable, left } = await ciOf(63, { ...options, at, ci: "git restore fixture" }).run();
      assert.deepEqual([code, stable, left.dirty], [0, false, 0]);
      again();
    }
  }
});

test("a script that writes over its own command goes back to the coder, and an edit of a person does not", async () => {
  write("mise.toml", MISE);
  write("tasks.toml", tasks({ check: "echo >> tasks.toml" }));
  git("add", ".");
  git("commit", "-qm", "chore: add the CI");
  const at = await tree(worktree).run();
  const command = await ciOfProject(worktree, at.head).run();
  for (const again of [() => {}, unseen]) {
    records.clear();
    const run = () => ciOf(66, { ...options, at, project: true, ci: command }).run();
    for (let i = 0; i < 3; i++) {
      const { stable, ci, head: judged, left } = await run();
      assert.deepEqual([stable, ci, judged, left.dirty], [false, command, at.head, 1]);
      again();
    }
    await setTimeout(20); // the clock of a file system ticks every few milliseconds
    write("tasks.toml", "{}");
    await assert.rejects(run(), /Move your work away|Put the files of the run back/);
    git("restore", "tasks.toml");
  }
});

test("a script that left another branch does not begin again there, where the project can have another one of that name", async () => {
  const seen = join(root, "ran");
  for (const [branch, script] of [["side", "echo other >> ../../ran"], ["main", "echo intended >> ../../ran; git switch -q side"]]) {
    git("switch", "-q", ...(branch === "main" ? ["main"] : ["-c", branch]));
    write("check.sh", script);
    git("add", ".");
    git("commit", "-qm", `chore: check ${branch}`);
  }
  const at = await tree(worktree).run();
  for (const script of [(n) => ciOf(n, { ...options, at, ci: "sh check.sh" }).run(), async (n) => (await checksOf(n, [{ command: "sh check.sh", why: "try" }], { ...options, at }).run())[0]])
    for (const again of [() => {}, unseen]) {
      records.clear();
      rmSync(seen, { force: true });
      git("switch", "-q", "main");
      for (let i = 0; i < 3; i++) {
        const { stable, head: judged, left } = await script(64);
        assert.deepEqual([stable, judged, left.branch], [false, at.head, "side"]);
        again();
      }
      assert.equal(readFileSync(seen, "utf8"), "intended\n");
      // A person who moves it after that is told so.
      git("switch", "-qc", "personal");
      await assert.rejects(script(64), /Move your work away/);
      git("switch", "-q", "main");
      git("branch", "-qD", "personal");
    }
  // Nobody can tell who switched beside a script whose end is unknown.
  records.clear();
  const crash = () => ciOf(65, { ...options, at, ci: `git switch -qc away; ${CRASH}` }).run();
  await assert.rejects(crash(), /Expected \S+ on main at \w+ after a script, found away at \w+\. Move your work away/);
  await assert.rejects(crash(), /found away at/);
  git("switch", "-q", "main");
  assert.equal((await ciOf(65, { ...options, at, ci: "true" }).run()).stable, true);
});

test("a commit that a person made after a script and took back is no reason for a question", async () => {
  // The log of Git has whole seconds. The script often ends in that of this commit, and the log then seems to show the one before.
  await setTimeout(1010);
  git("commit", "--allow-empty", "-qm", "feat: work");
  const at = await tree(worktree).run();
  const run = () => ciOf(23, { ...options, setup: { worktree, branch: "main" }, at, ci: "echo generated > output" }).run();
  await run();
  git("commit", "--allow-empty", "-qm", "docs: mine");
  git("reset", "-q", "--soft", at.head);
  assert.equal((await run()).left.head, at.head);
});

test("a script takes over from one whose trace lost a file, and needs the word of a person where work of the run is gone", async () => {
  const at = await tree(worktree).run();
  const run = (n, ci, from = at) => ciOf(n, { ...options, setup: { worktree, branch: "main" }, at: from, ci }).run();
  const { log } = await run(40, "echo generated > output");
  rmSync(`${log}.begun`);
  unseen();
  assert.equal((await run(40, "echo generated > output")).left.dirty, 1);
  // The script before had left that file, and this one took it away before it went down.
  const left = await tree(worktree).run();
  const command = `rm -f output; test -e ../gone || { touch ../gone; ${CRASH}; }`;
  for (let i = 0; i < 2; i++) await assert.rejects(run(41, command, left), /A script in \S+ was cut short, and a part of the work that the run had left uncommitted there before is gone or changed, by the script or by somebody else/);
});

test("a run that comes late to look at what its script left takes no change for the script's that came later", async (t) => {
  t.after(() => { commands.on = null; });
  const at = await tree(worktree).run();
  const step = { ...options, setup: { worktree, branch: "main" }, at };
  for (const [n, change, found] of [[50, () => write("personal", "mine"), "A script in \\S+ ended at \\S+, and personal in \\S+ is newer"], [51, () => git("commit", "--allow-empty", "-qm", "docs: mine"), "A script in \\S+ ended at \\S+, and (?:HEAD in \\S+ stood at|Git does not show where)"]])
    for (const [i, late] of [true, false].entries()) {
      let looks = 0;
      commands.on = (file, args) => {
        if (file !== "git" || !args.includes("--porcelain=v2")) return;
        const [log] = records.get(`scripts/paint/ci-${n}${i}`)?.logs ?? [];
        if (!log || !existsSync(`${log}.ended`) || looks++) return;
        // Six seconds have gone by since the script.
        const then = new Date(Date.now() - 6000);
        if (late) utimesSync(`${log}.ended`, then, then);
        change();
      };
      const running = ciOf(`${n}${i}`, { ...step, ci: "true" }).run();
      if (late) await assert.rejects(running, new RegExp(found));
      else await running;
      git("reset", "-q", "--hard", at.head);
      git("clean", "-qfd");
    }
});

test("where nobody can tell what a script left from what came later, a person can say that it is all of the run, for that state alone", async () => {
  const at = await tree(worktree).run();
  // A file that is gone has the time of its folder.
  for (const [n, ci, dirty] of [[20, "rm -f fixture", 1], [21, "git commit --allow-empty -qm generated; rm -f fixture", 1]]) {
    const run = () => ciOf(n, { ...options, setup: { worktree, branch: "main" }, at, ci }).run();
    await run();
    unseen();
    await setTimeout(20);
    write("personal", "mine");
    rmSync(join(worktree, "personal"));
    const said = await run().then(assert.fail, ({ message }) => message);
    const [, key] = /If all of it belongs to the run, first run t3 workflow store set '(accepted\/paint\/\w+)' true$/.exec(said) ?? assert.fail(said);
    for (const other of NO_CONSENT) {
      records.set(key, other);
      await assert.rejects(run(), ({ message }) => message === said, JSON.stringify(other));
    }
    records.set(key, true);
    write("personal", "mine");
    await assert.rejects(run(), /Move your work away/);
    rmSync(join(worktree, "personal"));
    assert.equal((await run()).left.dirty, dirty);
    git("reset", "-q", "--hard", at.head);
  }
});

test("a repeated script goes on from the commit of the first one, which no CI may make, and from no later commit of a person", async () => {
  const at = await tree(worktree).run();
  const run = () => ciOf(22, { ...options, setup: { worktree, branch: "main" }, at, ci: "git commit --allow-empty -qm generated" }).run();
  await run();
  const first = head();
  const again = await run();
  assert.deepEqual([again.head, again.stable, head()], [at.head, false, first]);
  unseen();
  await setTimeout(1010); // the log of Git has whole seconds
  git("commit", "--allow-empty", "-qm", "docs: mine");
  await assert.rejects(run(), MOVED);
});

test("a repeated script needs what the run has seen of the first one, also a file that has gone since", async () => {
  const at = await tree(worktree).run();
  const step = { ...options, setup: { worktree, branch: "main" }, at };
  for (const [n, run] of [(n, ci) => ciOf(n, { ...step, ci }).run(), (n, command) => checksOf(n, [{ command, why: "try" }], step).run()].entries()) {
    const again = () => run(60 + n, "test -e ../once || { touch ../once; echo generated > output; }");
    rmSync(join(worktree, "../once"), { force: true });
    await again();
    rmSync(join(worktree, "output"));
    await assert.rejects(again(), /Put the files of the run back, then run t3 workflow resume paint\. If the run can go on without them/);
    write("output", "generated\n");
    assert.equal([await again()].flat()[0].left.dirty, 1);
    rmSync(join(worktree, "output"));
  }
});
