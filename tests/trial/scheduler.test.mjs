// The machinery of the scheduler trial, without a T3 server: its real entry point plays scenarios that a test writes.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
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
`, ["--seed", "5"], { TEST_BUDGET_SECONDS: "5" });
  assert.equal(code, 1, out);
  const told = Object.fromEntries(out.split(/^(?=FAILED|passed)/m).slice(1).map((part) => [part.split(" ")[1], part]));
  assert.match(told.stalled, /The time of the scenario is up\. Last seen: still waiting\n[^]*the run is at step 3/);
  assert.match(told.hung, /scenarios\.py.* in hung[^]*The time of the scenario is up[^]*the run is at step 3/);
  assert.match(told.wrong, /AssertionError: not the same[^]*the run is at step 3/);
  for (const name of ["stalled", "hung", "wrong", ...more]) {
    assert.ok(Number(/in ([\d.]+) seconds after/.exec(told[name])[1]) <= 5, told[name]);
    assert.match(told[name], new RegExp(`Repeat it with: env TEST_BUDGET_SECONDS=5 mise --cd \\S+ run trial --seed 5 --scenarios \\S+ ${name}\n`));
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
  const [, stopped] = /^FAILED deaf in .*\n\nsaid before\nIt was killed at its deadline, after ([\d.]+) seconds\./m.exec(out) ?? assert.fail(out);
  assert.ok(Number(stopped) <= 5, out);
  assert.match(out, /^passed right/m);
  assert.deepEqual(survivors(), []);
});

test("the preparation has a limit of its own, and the time of a scenario begins after it", async () => {
  const both = await run(`
def _before(): time.sleep(1.2)
def works(): time.sleep(3.5)
`, [], { TEST_BUDGET_SECONDS: "5" });
  assert.equal(both.code, 0, both.out);
  const { out, code } = await run(`
def _before(): time.sleep(600)
def _last_state(): print("the server never listened")
def never(): (shared / "ran").touch()
`, [], { TEST_BUDGET_SECONDS: "5" });
  assert.equal(code, 1);
  assert.match(out, /^FAILED never[^]*in _before[^]*time of the scenario is up\nthe server never listened\nIt did not get past its preparation\./m);
  assert.ok(Number(/after ([\d.]+) of preparation/.exec(out)[1]) <= 2.5, out);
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

test("what the scenarios share is prepared once, before the first of them, and without it none runs", async () => {
  const { out, code } = await run(`
def _once():
    time.sleep(0.5)
    Path("../shared").mkdir()
    (shared / "once").open("a").write("1")
def _before(): assert Path("../shared").is_dir()
def one(): pass
def two(): pass
`, ["--at-once", "2"]);
  assert.equal(code, 0, out);
  assert.match(out, /^Prepared what the scenarios share in [^]*^2 passed, 0 failed/m);
  assert.equal(readFileSync(join(dir, "once"), "utf8"), "1");
  const failed = await run(`
def _once(): raise ValueError("no server")
def _last_state(): print("the log")
def one(): (shared / "ran").touch()
`);
  assert.equal(failed.code, 1);
  assert.match(failed.out, /^FAILED _once[^]*ValueError: no server\nthe log\n[^]*^No scenario can run without it: one\n[^]*^0 passed, 1 failed/m);
  assert.ok(!existsSync(join(dir, "ran")));
  assert.deepEqual([survivors(), folders().length], [[], 1]);
});

test("another scenario starts beside one at work only while three processors are idle for each of them", () => {
  // Each look at the machine gives the time and the idle seconds of all processors until then.
  const asked = (beside, ...looks) => JSON.parse(execFileSync("python3", ["-I", "-B", "-c", `
import json, sys
sys.path.insert(0, sys.argv[1])
import scheduler
scheduler.Room.look = staticmethod(iter(json.loads(sys.argv[2])).__next__)
room = scheduler.Room()
print(json.dumps([room.left(${beside}) for _ in range(${looks.length - 1})]))
`, join(ENTRY, ".."), JSON.stringify(looks)], { encoding: "utf8" }));
  assert.deepEqual(asked(1, [10, 100], [11, 106]), [true]);
  assert.deepEqual(asked(1, [10, 100], [11, 105.9]), [false], "the one at work can be quiet for a moment");
  assert.deepEqual([asked(2, [10, 100], [11, 108.9]), asked(2, [10, 100], [11, 109])], [[false], [true]]);
  assert.deepEqual(asked(1, [10, 100], [10.5, 107], [11, 107]), [false, true], "half a second is too short to tell");
  assert.deepEqual(asked(1, [10, 100], [14, 126], [16, 132]), [true, false], "only the time since the last answer counts");
});

// T3's journal in SQLite, with the columns that the trial reads. `_write` makes all its changes at the same moment.
const JOURNAL = `
import contextlib, sqlite3, threading, play
def _write(*changes):
    (play.base / "userdata").mkdir(parents=True, exist_ok=True)
    with contextlib.closing(sqlite3.connect(play.base / play.DATABASE)) as db, db:
        for change in changes: db.execute(change)
def _tables(): _write(
    "PRAGMA journal_mode = WAL",
    "CREATE TABLE workflow_runs (run_id, workflow, status, detail, result_json, started_at, ended_at)",
    "CREATE TABLE workflow_steps (run_id, name, kind, status, attempts, detail, result_json, started_at, ended_at)",
    "CREATE TABLE workflow_store (key, value_json)",
    "CREATE TABLE workflow_waits (run_id, name, request_json, signalled_at)")
def _run(rid, workflow): return f"INSERT INTO workflow_runs VALUES ('{rid}', '{workflow}', 'running', NULL, NULL, '2026-12-25T10:00:00.000Z', NULL)"
def _end(rid, status): return f"UPDATE workflow_runs SET status = '{status}', ended_at = 'now' WHERE run_id = '{rid}'"
def _step(rid, name, status, attempts=1, detail=None):
    ended, why = "NULL" if status == "running" else "'2026-12-25T10:00:02.000Z'", f"'{detail}'" if detail else "NULL"
    return f"INSERT INTO workflow_steps VALUES ('{rid}', '{name}', 'step', '{status}', {attempts}, {why}, NULL, '2026-12-25T10:00:01.000Z', {ended})"
`;

test("a wait for one run ends with that run while another one keeps writing", async () => {
  const { out, code } = await run(`${JOURNAL}
@contextlib.contextmanager
def _busy(*last):
    """A command and the program it started. The program takes one step after the other, and meanwhile the command does the last things."""
    _tables()
    _write(_run("r1", "github-comment"), _run("r2", "program"))
    over = threading.Event()
    def work():
        for n in range(10_000):
            if over.is_set(): return
            _write(_step("r2", f"step-{n}", "completed"), *(last if n == 20 else ()))
            time.sleep(0.01)
    program = threading.Thread(target=work)
    program.start()
    try: yield
    finally:
        over.set()
        program.join()
def ends():
    with _busy(_end("r1", "completed"), _step("r1", "onEnd", "completed")):
        assert play.checkpoint("r1", "completed").steps["onEnd"].attempts == 1
        assert play.look("r2").status == "running"
def asks():
    with _busy("UPDATE workflow_runs SET status = 'waiting', detail = 'owner-1' WHERE run_id = 'r1'"):
        play.checkpoint("r1", "waiting", "owner-1")
def pauses():
    with _busy("UPDATE workflow_runs SET status = 'paused', detail = 'offline' WHERE run_id = 'r1'"):
        try: play.reach("r1", lambda: None)
        except AssertionError as error: assert str(error) == "github-comment r1 is paused: offline"
        else: raise ValueError("The run gives nothing any more")
`, [], { TEST_BUDGET_SECONDS: "10" });
  assert.equal(code, 0, out);
});

test("a run whose own clean-up failed for good is reported at once", async () => {
  const { out, code } = await run(`${JOURNAL}
def cancelled():
    _tables()
    _write(_run("r1", "epic"), _end("r1", "cancelled"), _step("r1", "onEnd", "failed", 4, "Agents still running"))
    play.checkpoint("r1", "cancelled")
`);
  assert.equal(code, 1);
  assert.match(out, /The clean-up of epic r1 failed: Agents still running/);
  assert.ok(Number(/^FAILED cancelled in ([\d.]+)/m.exec(out)[1]) < 10, out);
});

test("a run has released what it held once the runs it started have cleaned up too", async () => {
  const { out, code } = await run(`${JOURNAL}
def _held(*last):
    """An epic that ended, and a loop of it that still holds a checkout."""
    _tables()
    _write(_run("r1", "epic"), _run("r2", "review-loop"), _end("r2", "completed"), _end("r1", "completed"), _step("r1", "onEnd", "completed"),
           "INSERT INTO workflow_store VALUES ('worktrees/shop', '[\\"r2\\"]')")
    threading.Timer(0.5, _write, [_step("r2", "onEnd", "completed"), *last]).start()
    return play.released("r1", "completed", "worktrees/")
def released():
    row, rows = _held("DELETE FROM workflow_store")
    assert row.id == "r1" and [row.id for row in rows] == ["r1", "r2"], rows
def kept():
    try: _held()
    except AssertionError as error: assert "worktrees/shop" in str(error), error
    else: raise ValueError("The checkout is still reserved")
`);
  assert.equal(code, 0, out);
});

test("a look at all runs shows them at one moment", async () => {
  const { out, code } = await run(`${JOURNAL}
def moment():
    _tables()
    _write(_run("r1", "epic"), "INSERT INTO workflow_store VALUES ('status', '\\"running\\"')")
    over = threading.Event()
    def change():
        while not over.is_set():
            for status in ("waiting", "running"):
                _write(f"UPDATE workflow_runs SET status = '{status}'", f"UPDATE workflow_store SET value_json = '\\"{status}\\"'")
    changes = threading.Thread(target=change)
    changes.start()
    try: seen = [(now.runs[0].status, now.store["status"]) for now in (play.look_around() for _ in range(500))]
    finally:
        over.set()
        changes.join()
    assert {status for status, _ in seen} == {"waiting", "running"} and all(status == stored for status, stored in seen), seen
`);
  assert.equal(code, 0, out);
});

test("the account of a failure has the steps from the journal, also when no server answers", async () => {
  const { out, code } = await run(`${JOURNAL}
_last_state = play.last_state
def fails():
    _tables()
    _write(_run("r1", "epic"), _step("r1", "settings", "completed"), _step("r1", "setup", "running"))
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
