#!/bin/sh
# The real T3, except for the threads: the played sessions have none. `writer` in HOME gives each thread a helper that is
# still at work. For the runs that ask for each other, ../show.py reads the journal of the real one.
set -eu
if test "$#" = 4 && test "$1 $2 $4" = "workflow show --json"; then
    exec python3 -I "$T3CODE_HOME/workflows/tests/trial/show.py" "$3"
fi
if test "$1" != thread; then
    exec "$HOME/bin/server" "$@"
fi
test "$2" = show
if test "$3" = --help; then
    echo --messages --json
elif test -e "$HOME/writer"; then
    printf '{"thread":{"threadId":"%s","status":"waiting","activeRunId":null,"updatedAt":"%s","pendingBackgroundTasks":[{"kind":"subagent","description":"writer","taskId":"writer"}]}}' "$3" "$(date -u +%FT%TZ)"
else
    printf '{"thread":{"threadId":"%s","status":"completed","activeRunId":null,"updatedAt":"%s"}}' "$3" "$(date -u +%FT%TZ)"
fi
