// The machinery of the scheduler trial, without a T3 server: its real entry point plays scenarios that a test writes.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { join } from "node:path";
import { text } from "node:stream/consumers";
import { afterEach, beforeEach, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const ENTRY = fileURLToPath(new URL("scheduler.py", import.meta.url));

let dir;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "trial-test-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

// Starts the trial on the Python source of its scenarios. Everything it writes goes under `dir`.
const start = (scenarios, args = [], env = {}) => {
  const file = join(dir, "scenarios.py");
  // Another trial of the same test can be reading the file.
  writeFileSync(`${file}.new`, `from pathlib import Path\nimport os, signal, subprocess, sys, time\nshared = Path(${JSON.stringify(dir)})\n${scenarios}`);
  renameSync(`${file}.new`, file);
  const trial = spawn("python3", ["-I", ENTRY, "--scenarios", file, ...args],
    { cwd: tmpdir(), env: { PATH: process.env.PATH, TMPDIR: dir, ...env }, stdio: ["ignore", "pipe", "pipe"] });
  const said = Promise.all([text(trial.stdout), text(trial.stderr), once(trial, "exit")])
    .then(([out, error, [code]]) => ({ out, error, code }));
  return { trial, said };
};
const run = (...given) => start(...given).said;
const orderOf = ({ out, error }) => /--seed (\d+),.*: (.+)/.exec(out)?.slice(1) ?? assert.fail(out + error);

// The live processes of the trial of this test: `dir` is in their environment or is above the folder they work in.
const survivors = () => readdirSync("/proc").filter((pid) => /^\d+$/.test(pid)).filter((pid) => {
  try {
    return readFileSync(`/proc/${pid}/environ`, "utf8").includes(dir) || readlinkSync(`/proc/${pid}/cwd`).startsWith(dir);
  } catch {
    return false; // it ended meanwhile, or belongs to somebody else
  }
});
const folders = () => readdirSync(dir).filter((name) => name.startsWith("trial-"));

// A process that left its parent's session and ignores a polite end.
const CHILD = `
def _leave(env=None):
    child = "import signal, time; signal.signal(signal.SIGTERM, signal.SIG_IGN); print(flush=True); time.sleep(600)"
    left = subprocess.Popen([sys.executable, "-c", child], env=env, start_new_session=True, stdout=subprocess.PIPE)
    left.stdout.readline()
`;

test("a seed repeats the order of the scenarios, and each trial without one prints a fresh seed", async () => {
  const six = "abcdef".split("").map((name) => `def ${name}(): pass\n`).join("");
  const [fresh, other] = await Promise.all([run(six), run(six)]);
  assert.equal(fresh.code, 0, fresh.out + fresh.error);
  assert.notEqual(orderOf(fresh)[0], orderOf(other)[0]);
  const again = await run(six, ["--seed", orderOf(fresh)[0], "f", "e", "d", "c", "b", "a"]);
  assert.deepEqual(orderOf(again), orderOf(fresh));
  const orders = await Promise.all(["1", "2", "3"].map((seed) => run(six, ["--seed", seed])));
  assert.equal(new Set(orders.map((said) => orderOf(said)[1])).size, 3);
});

test("only the scenarios named run, each in an empty home without the person's environment", async () => {
  const { out, code } = await run(`
def _helper(): raise AssertionError
def chosen():
    assert os.environ["HOME"] == os.getcwd() and sorted(os.listdir()) == ["entered", "output"], os.listdir()
    assert "SECRET" not in os.environ
def other(): raise AssertionError
`, ["chosen"], { SECRET: "x" });
  assert.equal(code, 0, out);
  assert.match(out, /^1 passed, 0 failed/m);
  assert.deepEqual(folders(), []);
});

test("an unknown name, an empty selection and an unusable budget are refused before a scenario starts", async () => {
  const one = `def known(): (shared / "ran").touch()\n`;
  const refusals = [
    [one, ["known", "unknwon"], {}, /unknown scenario unknwon\..* has known/],
    ["def _helper(): pass\n", [], {}, /has no scenarios/],
    [one, ["--at-once", "0"], {}, /--at-once must be at least 1/],
    [one, ["--seed", "x"], {}, /--seed/],
    ...["0", "-5", "1.5", "abc", "20s"].map((value) => [one, [], { TEST_BUDGET_SECONDS: value }, /TEST_BUDGET_SECONDS must be a positive whole number/]),
  ];
  for (const [scenarios, args, env, reason] of refusals) {
    const { error, code } = await run(scenarios, args, env);
    assert.equal(code, 2, error);
    assert.match(error, reason);
  }
  assert.ok(!existsSync(join(dir, "ran")));
  assert.deepEqual(folders(), []);
});

test("a stalled step ends at the deadline with the last state, and every failure is reported with its command", async () => {
  // More scenarios than run at once.
  const more = Array.from({ length: availableParallelism() }, (_, i) => `more_${i}`);
  const { out, code } = await run(`
${more.map((name) => `def ${name}(): raise ValueError("${name}")\n`).join("")}
from limit import wait_for
def _last_state(): print("the run is at step 3")
def stalled(): wait_for(lambda: "still waiting", lambda value: False)
def hung(): subprocess.run(["sleep", "600"])
def wrong(): assert 1 == 2, "not the same"
def right(): pass
`, ["--seed", "5"], { TEST_BUDGET_SECONDS: "3" });
  assert.equal(code, 1, out);
  const told = Object.fromEntries(out.split(/^(?=FAILED|passed)/m).slice(1).map((part) => [part.split(" ")[1], part]));
  assert.match(told.stalled, /The time of the scenario is up\. Last seen: still waiting\n[^]*the run is at step 3/);
  assert.match(told.hung, /scenarios\.py.* in hung[^]*The time of the scenario is up[^]*the run is at step 3/);
  assert.match(told.wrong, /AssertionError: not the same[^]*the run is at step 3/);
  for (const name of ["stalled", "hung", "wrong", ...more]) {
    assert.ok(Number(/in ([\d.]+) seconds after/.exec(told[name])[1]) <= 3, told[name]);
    assert.match(told[name], new RegExp(`Repeat it with: env TEST_BUDGET_SECONDS=3 mise --cd \\S+ run trial --seed 5 --scenarios \\S+ ${name}\n`));
  }
  assert.match(told.right, /^passed/);
  assert.match(out, new RegExp(`^1 passed, ${3 + more.length} failed[^]*^Repeat the whole order with: .* --seed 5 .* right stalled wrong$`, "m"));
  assert.deepEqual(survivors(), []);
});

test("a scenario deaf to its deadline is killed, and the others go on", async () => {
  const { out, code } = await run(`
def deaf():
    print("said before", flush=True)
    signal.pthread_sigmask(signal.SIG_BLOCK, [signal.SIGALRM])
    time.sleep(600)
def right(): pass
`, [], { TEST_BUDGET_SECONDS: "5" });
  assert.equal(code, 1);
  const [, took] = /^FAILED deaf in ([\d.]+) seconds .*\n\nsaid before\nIt was killed at its deadline\./m.exec(out) ?? assert.fail(out);
  assert.ok(Number(took) <= 5, out);
  assert.match(out, /^passed right/m);
  assert.deepEqual(survivors(), []);
});

test("the preparation has a limit of its own, and the time of a scenario begins after it", async () => {
  const both = await run(`
def _before(): time.sleep(0.8)
def works(): time.sleep(2)
`, [], { TEST_BUDGET_SECONDS: "3" });
  assert.equal(both.code, 0, both.out);
  const { out, code } = await run(`
def _before(): time.sleep(600)
def _last_state(): print("the server never listened")
def never(): (shared / "ran").touch()
`, [], { TEST_BUDGET_SECONDS: "3" });
  assert.equal(code, 1);
  assert.match(out, /^FAILED never[^]*in _before[^]*time of the scenario is up\nthe server never listened\nIt did not get past its preparation\./m);
  assert.ok(Number(/after ([\d.]+) of preparation/.exec(out)[1]) <= 1.5, out);
  assert.ok(!existsSync(join(dir, "ran")));
});

test("a clean-up that fails fails its scenario alone", async () => {
  const { out, code } = await run(`
def locked():
    Path("kept").mkdir()
    Path("kept/file").touch()
    os.chmod("kept", 0o500)
def right(): pass
`);
  const kept = join(/Its folder: (\S+)/.exec(out)?.[1] ?? assert.fail(out), "kept");
  chmodSync(kept, 0o700);
  assert.equal(code, 1);
  assert.match(out, /^FAILED locked[^]*Its clean-up failed: .*Permission denied/m);
  assert.match(out, /^passed right/m);
});

test("a run whose own clean-up failed for good is reported at once", async () => {
  const { out, code } = await run(`
def cancelled():
    import play
    play.everything, play.at_work = list, lambda ending: False
    end = {"name": "onEnd", "kind": "step", "status": "failed", "attempts": 4, "detail": "Agents still running"}
    row = {"runId": "r1", "workflow": "epic", "status": "cancelled", "detail": None, "endedAt": "now"}
    play.ask = lambda *questions: [{"run": row, "steps": [end]}]
    play.checkpoint("r1", "cancelled")
`);
  assert.equal(code, 1);
  assert.match(out, /The clean-up of epic r1 failed: Agents still running/);
  assert.ok(Number(/^FAILED cancelled in ([\d.]+)/m.exec(out)[1]) < 10, out);
});

test("several answers of T3 count only when they tell of the same state, and one always does", async () => {
  const { out, code } = await run(`
import play
class _T3:
    """Its run ends between the first two questions, or changes all the time."""
    def __init__(self, restless=False): self.at_work, self.asked, self.restless = True, 0, restless
    def everything(self): return self.at_work, self.asked if self.restless else None
    def ask(self, *questions):
        self.asked += 1
        answers = [self.at_work]
        self.at_work = False
        return [*answers, "held"][:len(questions)] if self.asked == 1 else [self.at_work, "free"][:len(questions)]
def _on(t3): play.everything, play.at_work, play.ask = t3.everything, lambda ending: False, t3.ask
def several():
    _on(t3 := _T3())
    assert play.settled(lambda at_work, entry: True, "show", "store") == [False, "free"] and t3.asked == 2
def single():
    _on(t3 := _T3(restless=True))
    assert play.settled(lambda at_work: True, "show") == [True] and t3.asked == 1
`);
  assert.equal(code, 0, out);
});

// T3's journal with one run and the given steps of it: name, kind and whether it has ended.
const JOURNAL = `
import contextlib, sqlite3, play
def _write(*steps):
    (play.base / "userdata").mkdir(parents=True, exist_ok=True)
    with contextlib.closing(sqlite3.connect(play.base / "userdata/statev2.sqlite")) as db, db:
        db.executescript("""DROP TABLE IF EXISTS workflow_runs; DROP TABLE IF EXISTS workflow_steps; DROP TABLE IF EXISTS workflow_store;
            CREATE TABLE workflow_runs (run_id, workflow, status, detail, started_at); CREATE TABLE workflow_store (key);
            CREATE TABLE workflow_steps (run_id, name, kind, status, attempts, detail, started_at, ended_at)""")
        db.execute("INSERT INTO workflow_runs VALUES ('r1', 'epic', 'running', NULL, '2026-12-25T10:00:00.000Z')")
        db.executemany("INSERT INTO workflow_steps VALUES ('r1', ?, ?, ?, 1, NULL, '2026-12-25T10:00:01.000Z', ?)",
                       [(name, kind, "completed" if ended else "running", "2026-12-25T10:00:02.000Z" if ended else None) for name, kind, ended in steps])
`;

test("T3 gets no question while a step is at work, and one that waits for another run is none", async () => {
  const { out, code } = await run(`${JOURNAL}
import threading
def _busy(*steps, ending=None):
    _write(*steps)
    return play.at_work(ending)
def work():
    assert _busy(("setup", "step", False)) and not _busy(("setup", "step", True))
    assert not _busy(("loop-1/start", "step", True), ("loop-1", "step", False))
    assert not _busy(("handoff/wait/0", "step", False)) and not _busy(("owner-1", "ask", False))
    assert _busy(ending="r1") and _busy(("onEnd", "step", False), ending="r1") and not _busy(("onEnd", "step", True), ending="r1")
def asks():
    _write(("setup", "step", False))
    ended = threading.Event()
    def finish():
        ended.set()
        _write(("setup", "step", True))
    play.ask = lambda *_: [ended.is_set()]
    threading.Timer(1.2, finish).start()
    assert play.settled(lambda _: True, "show") == [True]
`);
  assert.equal(code, 0, out);
});

test("the account of a failure has the steps from the journal, also when no server answers", async () => {
  const { out, code } = await run(`${JOURNAL}
_last_state = play.last_state
def fails():
    _write(("settings", "step", True), ("setup", "step", False))
    raise ValueError("wrong")
def early(): raise ValueError("too early")
`);
  assert.equal(code, 1, out);
  assert.match(out, /ValueError: wrong[^]*\nepic r1 running: None\n {2}settings \[step\] completed, attempt 1, 10:00:01\.000 to 10:00:02\.000\n {2}setup \[step\] running, attempt 1, 10:00:01\.000 to ?\n/);
  assert.match(out, /ValueError: too early[^]*\nThe runs:\n\(T3 has no journal of them: .*\)\n/);
});

test("no process survives its scenario, whether that passes, fails or stalls", async () => {
  const { out, code } = await run(`${CHILD}
def passes(): _leave()
def fails():
    _leave()
    raise ValueError("wrong")
def stalls():
    _leave()
    time.sleep(600)
`, [], { TEST_BUDGET_SECONDS: "3" });
  assert.equal(code, 1);
  assert.match(out, /^passed passes/m);
  assert.match(out, /^1 passed, 2 failed/m);
  assert.doesNotMatch(out, /These processes/, "a scenario left it to the end of the trial");
  assert.deepEqual(survivors(), []);
});

test("the clean-up of a scenario leaves another one alone whose name begins with its own, whichever ends first", async () => {
  for (const [first, last] of [["loop", "loop_again"], ["loop_again", "loop"]]) {
    const { out, code } = await run(`${CHILD}
from limit import wait_for
def ${first}():
    _leave()
    wait_for(lambda: Path("../${last}/entered").exists())
def ${last}():
    _leave()
    wait_for(lambda: Path("../${first}").exists())
    wait_for(lambda: not Path("../${first}").exists())
`, ["--at-once", "2"]);
    assert.equal(code, 0, out);
    assert.match(out, new RegExp(`^passed ${first} [^]*^passed ${last} [^]*^2 passed, 0 failed`, "m"));
    assert.doesNotMatch(out, /These processes/);
    assert.deepEqual([survivors(), folders()], [[], []]);
  }
  const { out } = await run("def wrong(): raise ValueError\n", ["--at-once", "3"]);
  assert.match(out, /^Repeat it with: .* --seed \d+ --at-once 3 --scenarios \S+ wrong$/m);
});

test("a process that dropped the mark of its trial is ended too, and fails the trial", async () => {
  const { out, code } = await run(`${CHILD}
def drops(): _leave(env={"PATH": "/usr/bin:/bin"})
`);
  assert.equal(code, 1, out);
  assert.match(out, /^These processes had left their scenario and its mark, and were ended: \d+ .*python/m);
  assert.deepEqual(survivors(), []);
});

for (const [signal, number] of [["SIGINT", 2], ["SIGTERM", 15]])
  test(`${signal} ends the trial with every process and folder of it`, async () => {
    const { trial, said } = start(`${CHILD}
def _work():
    _leave()
    (shared / "ready").touch()
    time.sleep(600)
def one(): _work()
def two(): _work()
def three(): _work()
`);
    while (!existsSync(join(dir, "ready"))) {
      assert.equal(trial.exitCode, null);
      await delay(20);
    }
    assert.notDeepEqual(survivors(), []);
    // A person can press the keys more than once, and mise passes the signal on too.
    while (trial.exitCode === null && trial.signalCode === null) {
      trial.kill(signal);
      await delay(5);
    }
    const { out, code } = await said;
    assert.equal(code, 128 + number, out);
    assert.match(out, /^Interrupted\. Not finished: (?=.*one)(?=.*two)(?=.*three)/m);
    assert.deepEqual(survivors(), []);
    assert.deepEqual(folders(), []);
  });
