"""The scenarios of the trial. Each function says what it proves, on its own projects and T3 server (scene.py).

They run in any order and several at a time. What depends on each other stays in one function."""

import json
import subprocess

from play import (
    DEFAULT_CODER, OTHER_CODER, STRANGER, TRUSTED, answer, assert_sealed, at_rest, check_all as _after,
    checkpoint, coders, command, entered, last_state as _last_state, launch, open_issue, prepare as _before, reach,
    released, reported, resume, runs, sessions, settled, show, store,
)
from server import api, base, configure, crash, home, run, shop, start


def lost_reply():
    """A parent whose start of a child lost its reply finds that child on resume and starts no second one.

    Until then the child waits and starts no session."""
    (home / "lose").touch()
    parent = launch("program", "retry", project=str(shop), issue=open_issue(), goal="List orders", milestones=1, planReviewers=[], approvePlan=True)
    data = checkpoint(parent, "paused")
    child, = [row["runId"] for row in runs() if row["workflow"] == "epic"]
    assert child in data["run"]["detail"], data["run"]
    reservation, = store("children/")
    assert reservation["value"]["parent"] == parent and reservation["value"]["id"] is None
    settled(lambda data: any(s["name"] == "handoff/0" and s["result"] == "false" for s in data["steps"]), ("show", child))
    assert [(s["run"], s["name"], s["project"]) for s in sessions()] == [(parent, "milestone-1", str(shop))]
    resume(parent)
    checkpoint(child, "waiting", "owner-1")
    reservation, = store("children/")
    assert reservation["value"]["parent"] == parent and reservation["value"]["id"] == child, reservation
    started, = [s for s in show(parent)[0]["steps"] if s["name"] == "epic-1/start"]
    assert started["status"] == "completed" and started["attempts"] == 2, started
    assert sorted(row["workflow"] for row in runs()) == ["epic", "program"]


def edited_settings():
    """An edit of the settings file while a run waits changes nothing in that run and the loops it starts later.

    The edit reaches the next run."""
    epic = launch("epic", "before", project=str(shop), task="List orders", planReviewers=[], approvePlan=True)
    checkpoint(epic, "waiting", "owner-1")
    configure(f'[roles.coder]\nmodel = "{OTHER_CODER}"\n')
    answer(epic, "owner-1", "approve")
    checkpoint(epic, "completed")
    loops = [row["runId"] for row in runs() if row["workflow"] == "review-loop"]
    assert len(loops) == 2 and coders(*loops) == {DEFAULT_CODER}, coders()
    after = launch("review-loop", "after", project=str(shop), task="List orders")
    checkpoint(after, "completed")
    assert coders(after) == {OTHER_CODER}, coders()


def after_restart():
    """The journal survives a crash of the server on the answer to a question.

    The question: exit 75 of a stand's script asks the owner for what is missing. After the restart no finished step
    repeats. The stand comes up on the same commits, and the milestone merges on the answer given before."""
    issue = open_issue(api)
    parent = launch("program", "crash", project=str(api), issue=issue, goal="List orders", milestones=1, planReviewers=[])
    _, questions = settled(
        lambda data, _: at_rest(data["run"]) or data["run"]["detail"] == "owner-merge-1", ("show", parent), ("questions",),
    )
    assert "Access required" in json.dumps(questions), questions
    assert (home / "stand").read_text().splitlines() == ["up", "down"]
    (home / "access").touch()
    (home / "armed").touch()
    answer(parent, "owner-merge-1", "again")
    reach(parent, (home / "answered").exists)
    crash()
    start()

    data, rows = released(parent, "stopped", "worktrees/", "stands/", "children/", "run-settings/", "scratch/")
    assert "limit of milestones" in data["run"]["detail"], data["run"]
    assert sorted(r["workflow"] for r in rows) == ["program", "review-loop"], rows
    steps = {s["name"]: s for s in data["steps"]}
    for name, attempts in {"owner-merge-1": 1, "stack-1-2": 2, "merge-1": 1}.items():
        assert steps[name]["attempts"] == attempts and steps[name]["status"] == "completed", steps[name]
    calls = [(s["run"], s["name"]) for s in sessions()]
    assert len(calls) == len(set(calls)), calls
    # The one CI run was at the commit that was merged.
    assert (home / "ci").read_text().split() == [run("git", "rev-parse", f"program/{parent[:8]}", cwd=api)]
    assert (home / "stand").read_text().splitlines() == ["up", "down", "up", "e2e", "down"]
    assert any((base / "workflow-files" / parent).glob("stand-*/*/stack-up.log"))
    said, _ = reported(f"program/{parent[:8]}")
    assert "## Milestone 1 merged: List" in said and "## Stand 1 of milestone 1: ⛔ it could not start" in said, said


def merged_milestone():
    """A program builds a milestone with an epic and merges it in both repositories."""
    (home / "access").touch()
    issue = open_issue()
    parent = launch("program", "merge", project=str(shop), issue=issue, goal="List orders", milestones=1, planReviewers=[])
    data, rows = released(parent, "stopped", "worktrees/", "stands/", "children/", "run-settings/", "scratch/")
    assert "limit of milestones" in data["run"]["detail"], data["run"]
    assert sorted(r["workflow"] for r in rows) == ["epic", "program", "review-loop", "review-loop"], rows
    assert all(r["status"] == "completed" and r["result"]["disposition"] == "passed" for r in rows if r["runId"] != parent), rows
    for loop in show(*(r["runId"] for r in rows if r["workflow"] == "review-loop")):
        queued = {s["name"] for s in loop["steps"] if s["kind"] == "queue"}
        assert {"@pool:loop-session", "@pool:project-ci"} <= queued, queued
    assert (base / "workflow-files/project-ci/0").is_file()
    branch = f"program/{parent[:8]}"
    for repo in [shop, api]:
        assert run("git", "show", f"{branch}:orders", cwd=repo) == repo.name
        assert (base / "worktrees" / repo.name / f"program-{parent[:8]}" / "orders").read_text().strip() == repo.name
    # Each repository has exactly one CI run, at the commit that was merged.
    heads = [run("git", "rev-parse", branch, cwd=repo) for repo in (shop, api)]
    observed = (home / "ci").read_text().splitlines()
    assert sorted(observed) == sorted(heads), observed
    said, pulls = reported(branch)
    assert "## Milestone 1 merged: List" in said, said
    assert pulls == ["o/shop", "o/api"], pulls
    assert_sealed(parent, issue)


def program_command():
    """The architect of a program started by comment reads what a trusted person wrote on the issue, and nothing else."""
    (home / "cancel").touch()  # the coders ask their owner, so that the program ends its work soon
    parent = command("program", (STRANGER, "stranger"), (TRUSTED, "owner"))
    architect = reach(parent, lambda: sessions(parent))[0]
    assert architect["project"] == str(shop) and TRUSTED in architect["brief"], architect


def epic_command():
    """An epic by comment delivers a pull request in each repository."""
    parent = command("epic")
    data = checkpoint(parent, "completed")
    assert data["run"]["result"]["disposition"] == "passed", data["run"]
    assert {s["project"] for s in sessions(parent)} == {str(shop), str(api)}
    _, pulls = reported(f"epic/{parent[:8]}")
    assert pulls == ["o/shop", "o/api"], pulls


def _cancel(parent, loops):
    """Cancels the run once the coders of its loops ask their owner. It ends all it started, and only then frees what
    they held."""
    rows, claims = settled(
        lambda rows, _: sum(r["detail"] == "owner-coder-1" for r in rows) == loops or any(map(at_rest, rows)),
        ("list",), ("store", "list", "worktrees/"),
    )
    started = [r["runId"] for r in rows if r["workflow"] == "review-loop"]
    assert len(started) == loops and sorted(c["value"] for c in claims) == sorted([parent, loop] for loop in started), claims
    run("t3", "workflow", "cancel", parent, "--reason", "Trial cancellation")
    _, rows = released(parent, "cancelled", "children/", "run-settings/", "scratch/")
    assert len(rows) == loops + 1 and {r["status"] for r in rows} == {"cancelled"}, rows


def cancelled_epic():
    """The cancellation of an epic ends both loops that wait for their owner."""
    (home / "cancel").touch()  # the coders ask their owner in place of working
    _cancel(launch("epic", "cancel", project=str(shop), task="List orders", planReviewers=[]), 2)


def cancelled_program():
    """The cancellation of a program ends the build that waits for the owner, merges nothing and says so on the issue."""
    (home / "cancel").touch()
    parent = launch("program", "cancel", project=str(api), issue=open_issue(api), goal="List orders", milestones=1, planReviewers=[])
    _cancel(parent, 1)
    branch = f"program/{parent[:8]}"
    assert not run("git", "diff", "--name-only", "main", branch, cwd=api)
    said, pulls = reported(branch)
    assert sum(line.startswith("## Question of the coder") for line in said) == 1 and not pulls, said
    assert f"## The program's run `{parent}` was cancelled" in said, said


def unknown_setting():
    """An unknown key in the settings file ends a run before its first session, and `t3 workflow show` names the key."""
    configure('[owner]\nlangauge = "German"\n')
    rid = launch("review-loop", "unknown", project=str(shop), task="List orders")
    checkpoint(rid, "stopped")
    assert "unknown key owner.langauge" in run("t3", "workflow", "show", rid)
    assert not sessions()


def active_writer():
    """A checkout stays reserved until the writer of a finished turn stopped, and the turn is not repeated."""
    (home / "writer").touch()
    rid = launch("review-loop", "writer", project=str(shop), task="List orders")
    data = checkpoint(rid, "paused")
    assert "Agent stop unconfirmed" in data["run"]["detail"], data["run"]
    held = f"worktrees{shop}"
    assert store(held) == [{"key": held, "value": [rid]}]
    assert not (home / "ci").exists()
    (home / "writer").unlink()
    resume(rid)
    data = checkpoint(rid, "completed")
    assert data["run"]["result"]["disposition"] == "passed"
    assert not store(held)
    assert [s["name"] for s in sessions(rid)].count("coder-1") == 1


def orphaned_ci():
    """A command that outlived its server and its run holds the checkout, and the next loop sees what it changed.

    The server dies after it recorded the cancellation of the run, while the CI of that run is still at work."""
    ci = 'touch "$HOME/in-ci"; while ! test -e "$HOME/finish-ci"; do sleep .1; done; touch late'
    rid = launch("review-loop", "busy", project=str(api), task="List orders", ci=ci)
    reach(rid, (home / "in-ci").exists)
    # The scheduler records cancellation before it finishes waiting for the command.
    # Kill only this scenario's server, leaving the checkout lock and CI intact.
    with (home / "server.log").open("a") as log:
        cancel = subprocess.Popen(["t3", "workflow", "cancel", rid, "--reason", "Trial crash"], stdout=log, stderr=log)
    settled(lambda data: data["run"]["status"] == "cancelled", ("show", rid))
    crash()
    cancel.wait()  # The server died before replying. Its journal confirms the cancellation.
    start()

    checkpoint(rid, "cancelled")
    state, = store("cancellation/" + rid)
    assert state["value"] == "idle"
    new = launch("review-loop", "after-crash", project=str(api), task="Follow up")
    reach(new, lambda: entered(new, "setup"))  # where it waits for the checkout
    held = f"worktrees{api}"
    assert store(held) == [{"key": held, "value": [rid]}]
    (home / "finish-ci").touch()
    data = checkpoint(new, "stopped")
    assert "1 uncommitted paths" in data["run"]["detail"], data["run"]
    assert (api / "late").exists() and not sessions(new)
    assert not store(held)
