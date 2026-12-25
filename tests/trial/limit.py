"""The one deadline of a scenario. It interrupts whatever the scenario calls: a wait, a program or the start of a server."""

import signal
import time


class TimeUp(BaseException):
    """The deadline passed. It is no Exception, so that no handler for another error takes it."""


def end_at(moment):
    """Raises TimeUp in the main thread at `moment` of the monotonic clock. It replaces the deadline set before."""
    def ring(*_):
        raise TimeUp("The time of the scenario is up")

    signal.signal(signal.SIGALRM, ring)
    signal.setitimer(signal.ITIMER_REAL, max(0.001, moment - time.monotonic()))


def wait_for(get, ready=bool):
    """The first value of `get` that is ready. At the deadline the error shows the last one."""
    value = None
    try:
        while not ready(value := get()):
            time.sleep(0.05)
        return value
    except TimeUp as end:
        raise TimeUp(f"{end}. Last seen: {str(value)[:500]}") from None
