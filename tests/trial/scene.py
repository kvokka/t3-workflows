"""One scenario in a process of its own, which scheduler.py starts with an empty folder as its home.

    python3 -I scene.py <file of scenarios> <name> <seconds>

Beside its scenarios the file can have four functions. `_before` prepares what a scenario works with. `_after` checks
what holds after each one. `_last_state` prints what a failure left. `_once` prepares what all scenarios have in common, in
the folder `shared` beside theirs. scheduler.py runs it like a scenario, alone and before the others.

When the process enters the scenario, it writes the time of the monotonic clock to the file `entered`. Whoever started it
stops it and all it left behind."""

import importlib.util
from pathlib import Path
import sys
import time
import traceback

sys.dont_write_bytecode = True
here = Path(__file__).resolve().parent
sys.path.insert(0, str(here))  # `-I` leaves the script's own folder out
from limit import end_at  # noqa: E402

# Parts of the seconds for a scenario. The preparation has a limit of its own, and the time of the scenario begins after
# it. That is for the work with its checks up to the first part, and up to the second for telling of a failure.
BEFORE = 0.5
WORK, ACCOUNT = 0.85, 0.94
ENTERED = "entered"
ONCE = "_once"


def main():
    file, name, seconds = sys.argv[1], sys.argv[2], int(sys.argv[3])
    # The preparation leaves the same parts for the account and the clean-up as the work does.
    entered = time.monotonic() + (BEFORE - 1) * seconds
    end_at(entered + WORK * seconds)
    spec = importlib.util.spec_from_file_location("scenarios", file)
    scenarios = importlib.util.module_from_spec(spec)

    def hook(name):
        return getattr(scenarios, name, lambda: None)()

    try:
        spec.loader.exec_module(scenarios)
        if name != ONCE:
            hook("_before")
        entered = time.monotonic()
        end_at(entered + WORK * seconds)
        draft = Path(f"{ENTERED}.new")
        draft.write_text(str(entered))
        draft.replace(ENTERED)
        getattr(scenarios, name)()
        if name != ONCE:
            hook("_after")
    except BaseException as error:
        end_at(entered + ACCOUNT * seconds)
        ours = [frame for frame in traceback.extract_tb(error.__traceback__) if Path(frame.filename).parent in (here, Path(file).parent)]
        print(*traceback.format_list(ours), *traceback.format_exception_only(error), sep="", end="")
        hook("_last_state")
        sys.exit(1)


if __name__ == "__main__":
    sys.stdout.reconfigure(line_buffering=True)
    main()
