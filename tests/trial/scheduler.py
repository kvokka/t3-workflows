"""Exercise the actual T3 scheduler with local Git projects, played sessions and a played GitHub.

    python3 -I tests/trial/scheduler.py [--seed <number>] [--at-once <number>] [--scenarios <file>] [names...]

Every function of scenarios.py is a scenario, and one whose name begins with `_` helps them. Each runs in its own
process with its own home, several at a time and in a random order. TEST_BUDGET_SECONDS limits a scenario from its entry
to the end of its clean-up. The preparation of its T3 server comes before that and may take half as long. What the
scenarios have in common is prepared once before all of them (`_once`), under the limit of a scenario.

Exit codes: 0 if every scenario passed, 1 if one failed or a process was left, 2 for a wrong argument or setting, and
128 plus the number of the signal that interrupted the trial."""

import argparse
import ast
import os
from pathlib import Path
import random
import re
import select
import shlex
import shutil
import signal
import subprocess
import sys
import tempfile
import time
import uuid

sys.dont_write_bytecode = True
here = Path(__file__).resolve().parent
sys.path.insert(0, str(here))  # `-I` leaves the script's own folder out
from processes import MARK, adopt, below, command, end, marked  # noqa: E402
from scene import BEFORE, ENTERED, ONCE  # noqa: E402

SIGNALS = (signal.SIGINT, signal.SIGTERM, signal.SIGHUP)
# The part of a scenario's time after which its process is stopped. It ends by itself before that (scene.py), and the
# rest is for the clean-up.
KILL = 0.96
# A scenario keeps up to three processors busy with its T3 server and the calls to it. On the four slow ones of a runner of
# GitHub, the longest scenario ran out of time beside another.
BUSY = 3
AT_ONCE = max(1, os.process_cpu_count() // 4)


class Room:
    """Whether the machine has room for one more scenario beside those at work.

    Other work can hold the processors as well. Beside it, two scenarios took each other's time until both ran out of it.
    Those at work can be quiet for a moment. So there has to be room for all of them at their busiest."""

    def __init__(self):
        self.last = self.look()

    @staticmethod
    def look():
        """The time, and for how long the processors have been idle until then, both in seconds."""
        idle, disk = map(int, Path("/proc/stat").read_text().split(maxsplit=6)[4:6])
        return time.monotonic(), (idle + disk) / os.sysconf("SC_CLK_TCK")

    def left(self, beside):
        """`beside`: how many are at work. Asked again within a second, it says no, since so short a time tells nothing."""
        (before, idle), (now, idle_now) = self.last, self.look()
        if now - before < 1:
            return False
        self.last = now, idle_now
        return (idle_now - idle) / (now - before) >= BUSY * (beside + 1)


class Scene:
    """A scenario at work: its process, its folder and its limits."""

    def __init__(self, name, file, trial, root, seconds):
        self.name, self.mark, self.folder, self.seconds = name, f"{trial}/{name}", root / name, seconds
        self.started = time.monotonic()
        self.folder.mkdir()
        # Nothing else of the person's environment reaches the scenario.
        env = {"HOME": str(self.folder), "TMPDIR": str(self.folder), "PATH": os.environ["PATH"], MARK: self.mark}
        with (self.folder / "output").open("w") as output:
            self.process = subprocess.Popen(
                [sys.executable, "-I", here / "scene.py", file, name, str(seconds)],
                cwd=self.folder, env=env, stdin=subprocess.DEVNULL, stdout=output, stderr=output, start_new_session=True,
            )
        self.ended = os.pidfd_open(self.process.pid)

    def entered(self):
        """When its preparation was over, or nothing before that."""
        file = self.folder / ENTERED
        return float(file.read_text()) if file.exists() else None

    def limit(self):
        """The end of its time. Until its entry that is the end of the time to prepare it."""
        entered = self.entered()
        return (self.started + (BEFORE - 1) * self.seconds if entered is None else entered) + self.seconds

    def kill(self):
        """When its process is stopped."""
        return self.limit() - (1 - KILL) * self.seconds

    def finish(self):
        """Ends every process of the scenario. What went wrong with it, or nothing after a pass, which deletes the folder."""
        code, limit, entered = self.process.poll(), self.limit(), self.entered()
        if code is None:
            # At once. The search for what it left behind takes its time on a busy machine.
            self.process.kill()
            self.process.wait()
            stopped = time.monotonic() - (entered or self.started)
        left = end(lambda: marked(self.mark), limit)
        os.close(self.ended)
        wrong = []
        if code != 0:
            said = (self.folder / "output").read_text(errors="replace").strip()
            wrong.append(said or f"It exited with {code} and said nothing.")
        if code is None:
            wrong[0] = f"{said}\nIt was killed at its deadline, after {stopped:.1f} seconds."
        if entered is None:
            wrong.append("It did not get past its preparation.")
        if left:
            wrong.append("These processes survived its clean-up: " + "; ".join(left))
        if not wrong:
            try:
                shutil.rmtree(self.folder)
            except OSError as error:
                wrong.append(f"Its clean-up failed: {error}")
        ended = time.monotonic()
        if not wrong and ended > limit:
            wrong.append("Its clean-up ended after the deadline.")
        entered = entered or ended
        self.took = f"{ended - entered:.1f} seconds after {entered - self.started:.1f} of preparation"
        return "\n".join(wrong).strip()


def arguments():
    parser = argparse.ArgumentParser(description="Run the workflows on T3's own scheduler with played agents and GitHub.")
    parser.add_argument("names", nargs="*", help="the scenarios to run, all by default")
    parser.add_argument("--seed", type=int, help="repeat the order of an earlier trial of the same scenarios")
    parser.add_argument("--at-once", type=int, help="how many scenarios run at the same time. By default one for every four processors, and fewer while other work holds them")
    parser.add_argument("--scenarios", type=Path, default=here / "scenarios.py", help="the file with the scenarios")
    given = parser.parse_args()
    if given.at_once is not None and given.at_once < 1:
        parser.error("--at-once must be at least 1")
    if sys.platform != "linux":
        parser.error("the trial needs Linux, for /proc and Landlock")
    # The names come from the source. Only the process of a scenario runs the code.
    try:
        tree = ast.parse(given.scenarios.read_text())
    except (OSError, SyntaxError) as error:
        parser.error(f"cannot read the scenarios: {error}")
    known = [node.name for node in tree.body if isinstance(node, ast.FunctionDef) and not node.name.startswith("_")]
    if unknown := set(given.names) - set(known):
        parser.error(f"unknown scenario {', '.join(sorted(unknown))}. {given.scenarios} has {', '.join(known) or 'none'}")
    if not known:
        parser.error(f"{given.scenarios} has no scenarios")
    # The same rule as for the runs of the workflows, in workflows/src/project/budgets.mjs.
    budget = os.environ.get("TEST_BUDGET_SECONDS") or "20"
    if not re.fullmatch("[0-9]+", budget) or not int(budget):
        parser.error(f"TEST_BUDGET_SECONDS must be a positive whole number of seconds, not {budget!r}")
    seed = random.randrange(2**31) if given.seed is None else given.seed
    once = any(ONCE in [getattr(node, "name", None), *(alias.asname for alias in getattr(node, "names", []))] for node in tree.body)
    return sorted(set(given.names or known)), once, seed, given.scenarios.resolve(), int(budget), given.at_once


def repeat(names, seed, file, seconds, at_once):
    """The command that runs these scenarios again, from any folder."""
    project = here.parents[1]
    own = [] if file == here / "scenarios.py" else ["--scenarios", str(file)]
    if at_once:
        own = ["--at-once", str(at_once), *own]
    return shlex.join(["env", f"TEST_BUDGET_SECONDS={seconds}", "mise", "--cd", str(project), "run", "trial",
                       "--seed", str(seed), *own, *names])


def interrupted(number, _):
    for other in SIGNALS:
        signal.signal(other, signal.SIG_IGN)  # a terminal and mise can both pass on one Ctrl+C
    sys.exit(128 + number)


def main():
    names, once, seed, file, seconds, at_once = arguments()
    order = names[:]
    random.Random(seed).shuffle(order)
    print(f"Random order with --seed {seed}, {seconds} seconds for one scenario, {at_once or f'up to {AT_ONCE}'} at a time: {' '.join(order)}")
    began = time.monotonic()
    trial = uuid.uuid4().hex
    root = Path(tempfile.mkdtemp(prefix="trial-"))
    waiting, running, passed, failed = [*[ONCE] * once, *order], [], 0, []
    room = Room()

    def next_one():
        """Whether one of those that wait can start now."""
        if not waiting or not running:
            return bool(waiting)
        alone = running[0].name == ONCE or len(running) >= (at_once or AT_ONCE)
        return not alone and bool(at_once or room.left(len(running)))

    adopt()
    for number in SIGNALS:
        signal.signal(number, interrupted)
    try:
        while waiting or running:
            while next_one():
                running.append(Scene(waiting.pop(0), file, trial, root, seconds))
            soonest = min(scene.kill() for scene in running) - time.monotonic()
            select.select([scene.ended for scene in running], [], [], min(max(0, soonest), 1 if waiting else 3600))
            for scene in running[:]:
                if scene.process.poll() is None and time.monotonic() < scene.kill():
                    continue
                wrong = scene.finish()
                running.remove(scene)
                if scene.name == ONCE and not wrong:
                    print(f"Prepared what the scenarios share in {scene.took}")
                    continue
                print(f"{'FAILED' if wrong else 'passed'} {scene.name} in {scene.took}")
                if not wrong:
                    passed += 1
                    continue
                failed.append(scene.name)
                print(f"\n{wrong}\n\nIts folder: {scene.folder}")
                if scene.name == ONCE:
                    print(f"No scenario can run without it: {' '.join(waiting)}")
                    waiting.clear()
                else:
                    print(f"Repeat it with: {repeat([scene.name], seed, file, seconds, at_once)}\n")
    finally:
        for number in SIGNALS:
            signal.signal(number, signal.SIG_IGN)
        unfinished = [scene.name for scene in running] + waiting

        def ours():
            return marked(trial) | below(os.getpid())

        # After the last scenario only a process that dropped the mark can be here.
        strays = [] if unfinished else [command(pid) for pid in ours()]
        left = end(ours, time.monotonic() + (1 - KILL) * seconds)
        for folder in root.iterdir():
            if folder.name not in failed:
                shutil.rmtree(folder, ignore_errors=True)
        if not failed:
            root.rmdir()
        if unfinished:
            print(f"Interrupted. Not finished: {' '.join(unfinished)}")
        if strays:
            print("These processes had left their scenario and its mark, and were ended: " + "; ".join(strays))
        if left:
            print("These processes survived the trial: " + "; ".join(left))
    print(f"{passed} passed, {len(failed)} failed in {time.monotonic() - began:.0f} seconds")
    if failed or strays or left:
        print(f"Failed: {' '.join(failed) or 'the clean-up'}\nRepeat the whole order with: {repeat(names, seed, file, seconds, at_once)}")
        sys.exit(1)


if __name__ == "__main__":
    sys.stdout.reconfigure(line_buffering=True)
    main()
