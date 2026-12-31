"""The scenarios of the trial. Each function says what it proves, on its own projects and T3 server (scene.py).

They run in any order and several at a time. What depends on each other stays in one function."""

import json
import subprocess

from limit import wait_for
from play import (
    DEFAULT_CODER, OTHER_CODER, STRANGER, TRUSTED, answer, assert_sealed, at_rest, check_all as _after,
    checkpoint, coders, command, last_state as _last_state, launch, look, look_around, open_issue, prepare as _before,
    prepare_all as _once, reach, released, reported, resume, runs, sessions, store,
)
from server import api, base, configure, crash, home, run, shop, start


def lost_reply():
    """A parent whose start of a child lost its reply finds that child on resume and starts no second one.

    Until then the child waits and starts no session."""
    (home / "lose").touch()
    parent = launch("program", "retry", project=str(shop), issue=open_issue(), goal="List orders", milestones=1, planReviewers=[], approvePlan=True)
    row = checkpoint(parent, "paused")
    child, = [row.id for row in runs("epic")]
    assert child in row.detail, row.detail
    reservation, = store("children/").values()
    assert reservation["parent"] == parent and reservation["id"] is None, reservation
    # Then it naps, and looks again after that.
    wait_for(lambda: look(child).steps.get("handoff/0"), lambda step: step and step.result == "false")
    assert [(s["run"], s["name"], s["project"]) for s in sessions()] == [(parent, "milestone-1", str(shop))]
    resume(parent)
    checkpoint(child, "waiting", "owner-1")
    reservation, = store("children/").values()
    assert reservation["parent"] == parent and reservation["id"] == child, reservation
    started = look(parent).steps["epic-1/start"]
    assert started.status == "completed" and started.attempts == 2, started
    assert sorted(row.workflow for row in runs()) == ["epic", "program"]


def edited_settings():
    """An edit of the settings file while a run waits changes nothing in that run and the loops it starts later.

    The edit reaches the next run."""
    epic = launch("epic", "before", project=str(shop), task="List orders", planReviewers=[], approvePlan=True)
    checkpoint(epic, "waiting", "owner-1")
    configure(f'[roles.coder]\nmodel = "{OTHER_CODER}"\n')
    answer(epic, "owner-1", "approve")
    checkpoint(epic, "completed")
    loops = [row.id for row in runs("review-loop")]
    assert len(loops) == 2 and coders(*loops) == {DEFAULT_CODER}, coders()
    after = launch("review-loop", "after", project=str(shop), task="List orders")
    checkpoint(after, "completed")
    assert coders(after) == {OTHER_CODER}, coders()


def after_restart():
    """The journal survives a crash of the server on the answer to a question.

    The question: exit 75 of a stand's script asks the owner for what is missing. After the restart no finished step
    repeats. The stand comes up on the same commits, and the milestone merges on the answer given before."""
    # This time the API is a product of its own and needs the same build and end-to-end commands.
    (api / "t3.json").write_bytes((shop / "t3.json").read_bytes())
    run("git", "add", "t3.json", cwd=api)
    run("git", "commit", "-qm", "test: connect the stand", cwd=api)
    run("git", "push", "-q", "origin", "main", cwd=api)
    issue = open_issue(api)
    parent = launch("program", "crash", project=str(api), issue=issue, goal="List orders", milestones=1, planReviewers=[])
    checkpoint(parent, "waiting", "owner-merge-1")
    questions = look_around().questions
    assert "Access required" in json.dumps(questions), questions
    assert (home / "stand").read_text().splitlines() == ["up", "down"]
    (home / "access").touch()
    (home / "armed").touch()
    answer(parent, "owner-merge-1", "again")
    reach(parent, (home / "answered").exists)
    crash()
    start(again=True)

    row, rows = released(parent, "stopped", "worktrees/", "stands/", "children/", "run-settings/", "scratch/")
    assert "limit of milestones" in row.detail, row.detail
    assert sorted(row.workflow for row in rows) == ["program", "review-loop"], rows
    for name, attempts in {"owner-merge-1": 1, "stack-1-2": 2, "merge-1": 1}.items():
        step = row.steps[name]
        assert step.attempts == attempts and step.status == "completed", (name, step)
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
    row, rows = released(parent, "stopped", "worktrees/", "stands/", "children/", "run-settings/", "scratch/")
    assert "limit of milestones" in row.detail, row.detail
    assert sorted(row.workflow for row in rows) == ["epic", "program", "review-loop", "review-loop"], rows
    built = [row for row in rows if row.id != parent]
    assert all(row.status == "completed" and row.result["disposition"] == "passed" for row in built), built
    for loop in (row for row in built if row.workflow == "review-loop"):
        queued = {name for name, step in loop.steps.items() if step.kind == "queue"}
        assert {"@pool:loop-session", "@pool:project-ci"} <= queued, queued
    assert (base / "workflow-files/project-ci/0").is_file()
    branch = f"program/{parent[:8]}"
    for repo in [shop, api]:
        assert run("git", "show", f"{branch}:orders", cwd=repo) == repo.name
        assert (base / "worktrees" / repo.name / f"program-{parent[:8]}" / "orders").read_text().strip() == repo.name
    # The server has no program of its own that could take the token out of what the build of the stand prints.
    printed = [file.read_text() for file in (base / "workflow-files" / parent).glob("stand-*/*/stack-build.out")]
    assert printed and set(printed) == {"built with [secret]\n"}, printed
    # Each repository has exactly one CI run, at the commit that was merged. The member needs no T3 actions.
    assert not run("git", "ls-tree", branch, "--", "t3.json", cwd=api)
    heads = [run("git", "rev-parse", branch, cwd=repo) for repo in (shop, api)]
    observed = (home / "ci").read_text().splitlines()
    assert sorted(observed) == sorted(heads), observed
    said, pulls = reported(branch)
    assert "## Milestone 1 merged: List" in said, said
    assert pulls == ["o/shop", "o/api"], pulls
    assert_sealed(parent, issue)


def program_command():
    """The architect of a program started by comment reads what a trusted person wrote on the issue, and nothing else."""
    parent = command("program", (STRANGER, "stranger"), (TRUSTED, "owner"))
    architect = reach(parent, lambda: sessions(parent))[0]
    assert architect["project"] == str(shop) and TRUSTED in architect["brief"], architect


def epic_command():
    """An epic by comment delivers a pull request in each repository."""
    parent = command("epic")
    row = checkpoint(parent, "completed")
    assert row.result["disposition"] == "passed", row.result
    assert {s["project"] for s in sessions(parent)} == {str(shop), str(api)}
    _, pulls = reported(f"epic/{parent[:8]}")
    assert pulls == ["o/shop", "o/api"], pulls


def _cancel(parent, loops):
    """Cancels the run once the coders of its loops ask their owner. It ends all it started, and only then frees what
    they held."""
    now = wait_for(look_around, lambda now: sum(row.detail == "owner-coder-1" for row in now.runs) == loops or any(map(at_rest, now.runs)))
    started = [row.id for row in now.runs if row.workflow == "review-loop"]
    claims = [chain for key, chain in now.store.items() if key.startswith("worktrees/")]
    assert len(started) == loops and sorted(claims) == sorted([parent, loop] for loop in started), claims
    run("t3", "workflow", "cancel", parent, "--reason", "Trial cancellation")
    _, rows = released(parent, "cancelled", "children/", "run-settings/", "scratch/")
    assert len(rows) == loops + 1 and {row.status for row in rows} == {"cancelled"}, rows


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
    """An unknown key in the settings file ends a run before its first session, and `t3 workflow show` names the key.

    The other scenarios play that command for the runs. Here the real one has to say the same."""
    configure('[owner]\nlangauge = "German"\n')
    rid = launch("review-loop", "unknown", project=str(shop), task="List orders")
    checkpoint(rid, "stopped")
    real, played = (json.loads(run(t3, "workflow", "show", rid, "--json")) for t3 in ("server", "t3"))
    assert "unknown key owner.langauge" in json.dumps(real), real
    assert played["run"] == {key: real["run"][key] for key in played["run"]}, (played["run"], real["run"])
    assert played["steps"] == [{key: step[key] for key in played["steps"][0]} for step in real["steps"]], (played["steps"], real["steps"])
    assert not sessions()


def active_writer():
    """A checkout stays reserved until the writer of a finished turn stopped, and the turn is not repeated."""
    (home / "writer").touch()
    rid = launch("review-loop", "writer", project=str(shop), task="List orders")
    row = checkpoint(rid, "paused")
    assert "Agent stop unconfirmed" in row.detail, row.detail
    held = f"worktrees{shop}"
    assert store(held) == {held: [rid]}
    assert not (home / "ci").exists()
    (home / "writer").unlink()
    resume(rid)
    row = checkpoint(rid, "completed")
    assert row.result["disposition"] == "passed", row.result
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
    wait_for(lambda: look(rid).status, "cancelled".__eq__)
    crash()
    cancel.wait()  # The server died before replying. Its journal confirms the cancellation.
    start(again=True)

    checkpoint(rid, "cancelled")
    assert store("cancellation/" + rid) == {"cancellation/" + rid: "idle"}
    new = launch("review-loop", "after-crash", project=str(api), task="Follow up")
    reach(new, lambda: "setup" in look(new).steps)  # where it waits for the checkout
    held = f"worktrees{api}"
    assert store(held) == {held: [rid]}
    (home / "finish-ci").touch()
    row = checkpoint(new, "stopped")
    assert "1 uncommitted paths" in row.detail, row.detail
    assert (api / "late").exists() and not sessions(new)
    assert not store(held)
