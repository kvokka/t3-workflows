"""The processes of a trial, on Linux. Each carries a random mark in its environment, which its children inherit.

Neither a name nor an age ever selects one, since the machine runs other T3 servers and their agents."""

import ctypes
import os
from pathlib import Path
import signal
import time

MARK = "TRIAL_MARK"


def adopt():
    """Makes this process the parent of every descendant that loses its own, so that `below` finds it."""
    if ctypes.CDLL(None, use_errno=True).prctl(36, 1, 0, 0, 0):  # PR_SET_CHILD_SUBREAPER
        raise OSError(ctypes.get_errno(), os.strerror(ctypes.get_errno()))


def marked(mark):
    """The live processes with this mark or one below it. `<trial>` finds all its scenarios, `<trial>/<scenario>` that one."""
    wanted = f"{MARK}={mark}".encode()
    found = set()
    for file in Path("/proc").glob("[0-9]*/environ"):
        try:
            if any(entry == wanted or entry.startswith(wanted + b"/") for entry in file.read_bytes().split(b"\0")):
                found.add(int(file.parent.name))
        except OSError:
            continue  # it ended meanwhile, or belongs to somebody else
    return found


def below(root):
    """The live processes under `root`, however deep, with or without a mark."""
    parents = {}
    for stat in Path("/proc").glob("[0-9]*/stat"):
        try:
            state, parent = stat.read_text().rsplit(")", 1)[1].split()[:2]
        except OSError:
            continue
        if state != "Z":
            parents[int(stat.parent.name)] = int(parent)
    found = {root}
    while more := {pid for pid, parent in parents.items() if parent in found} - found:
        found |= more
    return found - {root}


def command(pid):
    try:
        return f"{pid} {Path(f'/proc/{pid}/cmdline').read_text().replace(chr(0), ' ').strip()[:200]}"
    except OSError:
        return str(pid)


def handle(pid):
    try:
        return os.pidfd_open(pid)
    except ProcessLookupError:
        return None


def end(find, limit):
    """Kills what `find` finds until two looks in a row find nothing. The commands still alive at `limit`.

    One look can miss a process that is just being replaced by another program."""
    clean = 0
    while clean < 2:
        alive = find()
        clean = 0 if alive else clean + 1
        if alive and time.monotonic() > limit:
            return [command(pid) for pid in alive]
        # A number can go to another process after the look. A handle can't, so look again once it is open.
        handles = {pid: handle(pid) for pid in alive}
        confirmed = find() if alive else set()
        for pid, opened in handles.items():
            if opened is None:
                continue
            if pid in confirmed:
                try:
                    signal.pidfd_send_signal(opened, signal.SIGKILL)
                except ProcessLookupError:
                    pass
            os.close(opened)
        time.sleep(0.01)
    return []
