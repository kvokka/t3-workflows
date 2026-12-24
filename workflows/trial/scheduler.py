"""Exercise the actual T3 scheduler with local Git projects and synthetic sessions."""

import ctypes
import json
import os
from pathlib import Path
import shutil
import signal
import socket
import struct
import subprocess
import sys
import tempfile
import time

source = Path(__file__).resolve().parents[1]
home = Path(tempfile.mkdtemp(prefix="scheduler-"))
base = home / "server-data"
workflows = base / "workflows"
root = home / "o/root"
worker = home / "o/worker"
bin_dir = home / "bin"


def run(*args, cwd=home):
    return subprocess.check_output(args, cwd=cwd, text=True, timeout=20).strip()


def isolate(port):
    # Landlock restricts TCP binds and connects in this process and every child. Any ruleset also refuses to rename or
    # link between folders unless a rule allows it, and git and T3 do both.
    if sys.platform != "linux" or os.uname().machine not in ("x86_64", "aarch64"):
        raise RuntimeError("Run the scheduler trial on Linux x86-64 or ARM64 with Landlock TCP support.")
    libc = ctypes.CDLL(None, use_errno=True)
    pair = ctypes.c_uint64 * 2

    def require(rc):
        if rc < 0:
            raise OSError(ctypes.get_errno(), os.strerror(ctypes.get_errno()))
        return rc

    tcp = 3  # LANDLOCK_ACCESS_NET_BIND_TCP | LANDLOCK_ACCESS_NET_CONNECT_TCP
    refer = 1 << 13  # LANDLOCK_ACCESS_FS_REFER
    rules = require(libc.syscall(444, pair(refer, tcp), 16, 0))  # landlock_create_ruleset
    slash = os.open("/", os.O_PATH)
    require(libc.syscall(445, rules, 1, struct.pack("=Qi", refer, slash), 0))  # LANDLOCK_RULE_PATH_BENEATH
    os.close(slash)
    require(libc.syscall(445, rules, 2, pair(tcp, port), 0))  # LANDLOCK_RULE_NET_PORT
    require(libc.prctl(38, 1, 0, 0, 0))  # PR_SET_NO_NEW_PRIVS
    require(libc.syscall(446, rules, 0))  # landlock_restrict_self
    os.close(rules)
    os.chdir(home)
    bin_dir.mkdir()
    for name in ["node", "jq", "t3", "age"]:
        (bin_dir / ("server" if name == "t3" else name)).symlink_to(Path(shutil.which(name)).resolve())
    os.environ.clear()
    os.environ.update(
        HOME=str(home), T3CODE_HOME=str(base), T3CODE_WORKFLOWS=str(workflows),
        TMPDIR=str(home), PATH=f"{bin_dir}:/usr/bin:/bin", USER="trial",
        T3CODE_HOST="127.0.0.1", T3CODE_PORT=str(port), GIT_CONFIG_NOSYSTEM="1",
        T3CODE_AUTO_BOOTSTRAP_PROJECT_FROM_CWD="false",
        T3CODE_TELEMETRY_ENABLED="false", T3CODE_OTEL_SDK_DISABLED="true",
        FNOX_AGE_KEY_FILE=str(home / "key"),
    )
    run("ssh-keygen", "-q", "-t", "ed25519", "-N", "", "-f", home / "key")
    (base / "userdata").mkdir(parents=True)
    (base / "userdata/settings.json").write_text('{"workflowsEnabled":true}')

    def tool(name, body):
        file = bin_dir / name
        file.write_text("#!/bin/sh\nset -eu\n" + body + "\n")
        file.chmod(0o700)

    tool("gh", 'exec flock "$HOME/github.json" node "$T3CODE_WORKFLOWS/trial/gh.mjs" "$@"')
    tool("mise", """test "$*" = "env --json"
echo '{}'""")
    tool("t3", """if test "$1" = thread; then
    test "$2" = show
    status=completed
    tasks=
    if test -e "$HOME/writer"; then
        status=waiting
        tasks=',"pendingBackgroundTasks":[{"kind":"subagent","description":"writer","taskId":"writer"}]'
    fi
    printf '{"thread":{"threadId":"%s","status":"%s","activeRunId":null%s}}' "$3" "$status" "$tasks"
    exit
fi
exec "$HOME/bin/server" "$@"
""")


def fixtures():
    shutil.copytree(source, workflows, ignore=shutil.ignore_patterns("*.test.mjs", "github-comment.mjs"))
    lib = workflows / "lib"

    def inject(file, original, fake, exported):
        script = lib / file
        code = script.read_text()
        assert code.count(original) == 1, (file, original)
        script.write_text(f'import {{ {exported} }} from "../trial/fakes.mjs";\n' + code.replace(original, fake))

    inject("brief.mjs", "T3.agent.try(", "agent(runId, ", "agent")
    inject("runs.mjs", "T3.start(", "dispatch(", "dispatch")
    inject("step.mjs", "T3.step(", "withCrash(", "withCrash")
    run("git", "config", "--global", "user.name", "Trial")
    run("git", "config", "--global", "user.email", "trial@example.org")
    for repo in [root, worker]:
        repo.mkdir(parents=True)
        run("git", "init", "-qb", "main", cwd=repo)
        scripts = {"ci": 'test -s orders && echo "$(git rev-parse HEAD) ${EPIC_ROOT_SHA:-root}" >> "$HOME/ci"'}
        if repo == root:
            # The root's coder writes `orders`, which the worker's gate consumes: its CI runs again at the final root.
            repos = {"root": {"path": "."}, "worker": {"path": "../worker", "sharedChecks": ["orders"]}}
            (root / "epic.json").write_text(json.dumps({"repos": repos}))
            scripts.update({
                "stack-up": 'echo up >> "$HOME/stand"; test -e "$HOME/access" || { echo "Access required" >&2; exit 75; }',
                "stack-down": 'echo down >> "$HOME/stand"',
                "stack-e2e": 'test -s orders && echo e2e >> "$HOME/stand"',
            })
        (repo / "t3.json").write_text(json.dumps({"scripts": [{"name": k, "command": v} for k, v in scripts.items()]}))
        run("git", "add", ".", cwd=repo)
        run("git", "commit", "-qm", "test: create project", cwd=repo)
        run("git", "clone", "-q", "--bare", repo, f"{repo}.git")
        run("git", "remote", "add", "origin", f"{repo}.git", cwd=repo)
        run("git", "fetch", "-q", "origin", cwd=repo)


def workflow(*args):
    return json.loads(run("t3", "workflow", *args, "--json"))


def wait_for(get, ready, seconds=100):
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        value = get()
        if ready(value):
            return value
        time.sleep(0.25)
    raise TimeoutError(str(value)[:1500])


def start(port):
    with (home / "server.log").open("a") as log:
        server = subprocess.Popen(
            ["t3", "serve", "--host", "127.0.0.1", "--port", str(port), "--no-browser", str(root)],
            cwd=home, stdout=log, stderr=subprocess.STDOUT, start_new_session=True,
        )
    try:
        def listening():
            assert server.poll() is None, "Server failed, see server.log"
            runtime = base / "userdata/server-runtime.json"
            if not runtime.exists():
                return False
            bound = json.loads(runtime.read_text())
            if bound["pid"] != server.pid:
                return False
            assert (bound["host"], bound["port"]) == ("127.0.0.1", port)
            return True

        wait_for(listening, bool, 20)
        return server
    except BaseException:
        stop(server)
        raise


def stop(server, crash=False):
    if server.poll() is None:
        os.killpg(server.pid, signal.SIGKILL if crash else signal.SIGTERM)
        try:
            server.wait(timeout=8)
        except subprocess.TimeoutExpired:
            os.killpg(server.pid, signal.SIGKILL)
            server.wait()


def begin(key):
    issue = run("gh", "issue", "create", "--title", key, "--body", "", cwd=root)
    payload = {"root": str(root), "issue": issue, "goal": "List orders", "milestones": 1, "epic": {"planReviewers": []}}
    return workflow("start", "program", "--key", key, "--input", json.dumps(payload))["run"]["runId"]


def checkpoint(rid, status):
    def reached(data):
        row = data["run"]
        if row["endedAt"]:
            return any(s["name"] == "onEnd" and s["status"] == "completed" for s in data["steps"])
        return row["status"] == "paused" or row["status"] == status == "waiting"

    data = wait_for(lambda: workflow("show", rid), reached)
    assert data["run"]["status"] == status, data["run"]
    return data


def resume(rid):
    run("t3", "workflow", "resume", rid)


def lost_reply():
    (home / "lose").touch()
    parent = begin("retry")
    data = checkpoint(parent, "paused")
    child, = [row for row in workflow("list") if row["workflow"] == "epic"]
    assert child["runId"] in data["run"]["detail"], data["run"]
    reservation, = store("children/")
    assert reservation["value"]["parent"] == parent and reservation["value"]["id"] is None
    wait_for(
        lambda: workflow("show", child["runId"]),
        lambda data: any(s["name"] == "handoff/0" and s["result"] == "false" for s in data["steps"]),
    )
    assert (home / "calls").read_text().splitlines() == [parent + " milestone-1 root"]
    resume(parent)
    data = checkpoint(parent, "waiting")
    assert data["run"]["detail"] == "owner-merge-1", data["run"]
    assert "Access required" in json.dumps(workflow("questions"))
    assert (home / "stand").read_text().splitlines() == ["up", "down"]
    (home / "access").touch()
    (home / "armed").touch()
    run("t3", "workflow", "signal", "--run", parent, "--wait", "owner-merge-1", '{"choice":"again"}')
    wait_for((home / "answered").exists, bool, 20)
    return parent


def store(prefix):
    return workflow("store", "list", prefix)


def github(parent):
    hub = json.loads((home / "github.json").read_text())
    said = [c["body"].split("\n")[0] for i in hub["issues"] for c in i["comments"]]
    return said, [p["url"].rsplit("/", 1)[0] for p in hub["pulls"] if p["headRefName"] == f"program/{parent[:8]}"]


def assert_chain(rows):
    assert sorted(r["workflow"] for r in rows) == ["epic", "program", "review-loop", "review-loop"]


def after_restart(parent):
    data = checkpoint(parent, "stopped")
    assert "limit of milestones" in data["run"]["detail"], data["run"]
    steps = {s["name"]: s for s in data["steps"]}
    for name, attempts in {"epic-1/start": 2, "owner-merge-1": 1, "stack-1-2": 2, "merge-1": 1}.items():
        assert steps[name]["attempts"] == attempts and steps[name]["status"] == "completed", steps[name]
    runs = workflow("list")
    assert_chain(runs)
    for r in runs:
        if r["runId"] != parent:
            assert r["status"] == "completed" and r["result"]["disposition"] == "passed", r
        if r["workflow"] == "review-loop":
            queued = {s["name"] for s in workflow("show", r["runId"])["steps"] if s["kind"] == "queue"}
            assert {"@pool:loop-session", "@pool:project-ci"} <= queued, queued
    for repo in [root, worker]:
        assert run("git", "show", f"program/{parent[:8]}:orders", cwd=repo) == repo.name
        assert (base / "worktrees" / repo.name / f"program-{parent[:8]}" / "orders").read_text().strip() == repo.name
    files = base / "workflow-files"
    assert (files / "project-ci/0").is_file()
    assert any((files / parent).glob("stand-*/*/stack-up.log"))
    calls = (home / "calls").read_text().splitlines()
    assert len(calls) == len(set(calls)), calls
    # Each (member, root) pair has exactly one CI run, including the final recheck.
    root_base = run("git", "rev-parse", "main", cwd=root)
    root_head, worker_head = (run("git", "rev-parse", f"program/{parent[:8]}", cwd=p) for p in (root, worker))
    expected = [f"{root_head} root", f"{worker_head} {root_base}", f"{worker_head} {root_head}"]
    observed = (home / "ci").read_text().splitlines()
    assert sorted(observed) == sorted(expected), observed
    assert (home / "stand").read_text().splitlines() == ["up", "down", "up", "e2e", "down"]
    assert not store("worktrees/") and not store("stands/") and not store("children/")
    assert not workflow("questions")
    said, pulls = github(parent)
    assert "## Milestone 1 merged: List" in said and "## Stand 1 of milestone 1: ⛔ it could not start" in said, said
    assert pulls == ["https://github.com/o/root/pull", "https://github.com/o/worker/pull"], pulls
    print("Recovered the lost child reply and the answer to exit 75.", flush=True)


def cancel_waiting():
    (home / "cancel").touch()
    parent = begin("cancel")
    rows = wait_for(
        lambda: [r for r in workflow("list") if not r["endedAt"]],
        lambda rows: sum(r["detail"] == "owner-coder-1" for r in rows) == 2,
    )
    assert_chain(rows)
    claims = store("worktrees/")
    epic, = (r["runId"] for r in rows if r["workflow"] == "epic")
    loops = {r["runId"] for r in rows if r["workflow"] == "review-loop"}
    assert {c["value"][-1] for c in claims} == loops
    assert all(c["value"][:-1] == [parent, epic] for c in claims)
    run("t3", "workflow", "cancel", parent, "--reason", "Trial cancellation")
    for r in rows:
        checkpoint(r["runId"], "cancelled")
    assert not store("children/") and not workflow("questions")
    for repo in (root, worker):
        assert not run("git", "diff", "--name-only", "main", f"program/{parent[:8]}", cwd=repo)
    said, pulls = github(parent)
    assert sum(line.startswith("## Question of the coder") for line in said) == 2 and not pulls, said
    assert f"## The program's run `{parent}` was cancelled" in said, said
    (home / "cancel").unlink()
    print("Cancelled the waiting program, epic and loops.", flush=True)


def active_writer():
    (home / "writer").touch()
    payload = {"project": str(root), "task": "List orders"}
    before = (home / "ci").read_text()
    rid = workflow("start", "review-loop", "--key", "writer", "--input", json.dumps(payload))["run"]["runId"]
    data = checkpoint(rid, "paused")
    assert "Agent stop unconfirmed" in data["run"]["detail"], data["run"]
    held = "worktrees" + str(root)
    assert store(held) == [{"key": held, "value": [rid]}]
    assert (home / "ci").read_text() == before
    (home / "writer").unlink()
    resume(rid)
    data = checkpoint(rid, "completed")
    assert data["run"]["result"]["disposition"] == "passed"
    assert not store(held)
    assert (home / "calls").read_text().count(rid + " coder-1 ") == 1
    print("Held the checkout until the writer stopped.", flush=True)


def crash_during_cancel(server):
    ci = 'touch "$HOME/in-ci"; while ! test -e "$HOME/finish-ci"; do sleep .1; done; touch late'
    payload = {"project": str(worker), "task": "List orders", "ci": ci}
    rid = workflow("start", "review-loop", "--key", "busy", "--input", json.dumps(payload))["run"]["runId"]
    wait_for((home / "in-ci").exists, bool)
    # The scheduler records cancellation before it finishes waiting for the command.
    # Kill only this trial server, leaving the checkout lock and CI intact.
    with (home / "server.log").open("a") as log:
        cancel = subprocess.Popen(["t3", "workflow", "cancel", rid, "--reason", "Trial crash"], stdout=log, stderr=log)
        try:
            wait_for(lambda: workflow("show", rid), lambda data: data["run"]["status"] == "cancelled")
            server.kill()
            server.wait(timeout=8)
            cancel.wait(timeout=8)  # The server died before replying. Its journal confirms the cancellation.
        finally:
            if cancel.poll() is None:
                cancel.kill()
                cancel.wait()
    return rid


def orphaned_ci(rid):
    checkpoint(rid, "cancelled")
    assert store("cancellation/" + rid)[0]["value"] == "idle"
    payload = {"project": str(worker), "task": "Follow up"}
    new = workflow("start", "review-loop", "--key", "after-crash", "--input", json.dumps(payload))["run"]["runId"]
    wait_for(lambda: workflow("show", new), lambda data: any(s["name"] == "setup" for s in data["steps"]))
    held = "worktrees" + str(worker)
    assert store(held) == [{"key": held, "value": [rid]}]
    (home / "finish-ci").touch()
    data = checkpoint(new, "stopped")
    assert "1 uncommitted paths" in data["run"]["detail"], data["run"]
    assert (worker / "late").exists() and new not in (home / "calls").read_text()
    assert not store(held)
    print("Waited for orphaned CI and caught its edit before the next coder.", flush=True)


def main():
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(1))
    print("Trial", home, flush=True)
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    isolate(port)
    fixtures()
    server = start(port)
    try:
        for repo in (root, worker):
            run("t3", "project", "add", repo)
        parent = lost_reply()
        stop(server, crash=True)
        server = start(port)
        after_restart(parent)
        cancel_waiting()
        active_writer()
        rid = crash_during_cancel(server)
        server = start(port)
        orphaned_ci(rid)
        unexpected = home / "unexpected-gh"
        assert not unexpected.exists(), unexpected.read_text()
    finally:
        (home / "finish-ci").touch()
        stop(server)
        if (home / "in-ci").exists():
            run("flock", ".", "true", cwd=worker)


if __name__ == "__main__":
    main()
    shutil.rmtree(home)
