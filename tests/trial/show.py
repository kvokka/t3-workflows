"""Prints a run and its steps as `t3 workflow show <run> --json` does, straight from T3's journal.

Each start of T3's command line takes over half a second of a processor. The runs ask for each other several times, and
on a busy machine that took the longest scenarios out of their time. `unknown_setting` compares this with the real one.
It leaves out what no workflow reads. A scenario has one version of each workflow, so none of its runs is retired."""

import contextlib
import json
import os
import sqlite3
import sys

RUN = {"runId": "run_id", "workflow": "workflow", "version": "version", "title": "title", "status": "status", "detail": "detail",
       "result": "result_json", "pauses": "pauses", "startedAt": "started_at", "updatedAt": "updated_at", "endedAt": "ended_at"}
STEP = {"name": "name", "kind": "kind", "status": "status", "attempts": "attempts", "detail": "detail", "threadId": "thread_id",
        "result": "result_json", "said": "said", "startedAt": "started_at", "endedAt": "ended_at"}


def rows(db, table, columns, rid):
    asked = db.execute(f"SELECT {', '.join(columns.values())} FROM {table} WHERE run_id = ? ORDER BY started_at, rowid", (rid,))
    for values in asked:
        row = dict(zip(columns, values))
        yield row | {"result": None if row["result"] is None else json.loads(row["result"])}


rid = sys.argv[1]
with contextlib.closing(sqlite3.connect(f"file:{os.environ['T3CODE_HOME']}/userdata/statev2.sqlite?mode=ro", uri=True)) as db:
    db.execute("BEGIN")
    run = next(rows(db, "workflow_runs", RUN, rid), None)
    if run is None:
        sys.exit(f"No workflow run {rid}")
    print(json.dumps({"run": run | {"retired": False}, "steps": list(rows(db, "workflow_steps", STEP, rid))}))
