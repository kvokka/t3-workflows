# Stand diagnostics

Run `node ~/.t3/workflows/lib/stand-diagnostics.mjs` on the T3 server. It reads stand records, run statuses,
results and related program runs, counts running Docker Compose containers whose project equals the stand ID, and
lists temporary stack log names. It does not print stored environments or log contents, run stack scripts, or change
anything. The result column checks for a `run-results/<run id>` key. Loops and epics write these keys. Programs
record settled milestones separately, so a program run normally has no such key. A retired run cannot continue; a related run may still
be working. Compose is only one possible resource: zero containers does not prove a stand is gone, and a matching
container does not prove it belongs to the recorded stand. Inspect the run and resource configuration before acting.
Logs are under `$TMPDIR/stand-<id>/` (or the system temporary directory); their contents may contain credentials.
Docker errors are reported as unknown. The command requires `t3` and `docker` on PATH.
