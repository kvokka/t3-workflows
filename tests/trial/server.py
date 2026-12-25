"""The trial's own T3 server: a temporary HOME, the kernel's limits on the network, the played tools and the projects."""

import ctypes
import json
import os
from pathlib import Path
import shlex
import shutil
import signal
import struct
import subprocess
import sys
import tempfile
import time

source = Path(__file__).resolve().parents[2]
home = Path(tempfile.mkdtemp(prefix="scheduler-"))
base = home / "server-data"
workflows = base / "workflows"
bin_dir = home / "bin"
settings = home / ".config/t3-workflows/settings.toml"
# The product: its platform and the one member that engineering/platform.toml names.
shop = home / "o/shop"
api = home / "o/api"


def run(*args, cwd=home, **env):
    done = subprocess.run(args, cwd=cwd, env={**os.environ, **env}, capture_output=True, text=True, timeout=20)
    if done.returncode:
        raise RuntimeError(f"{shlex.join(map(str, args))} in {cwd} exited {done.returncode}: {done.stderr or done.stdout}")
    return done.stdout.strip()


def isolate():
    # Landlock restricts TCP binds and connects in this process and every child. Any ruleset also refuses to rename or
    # link between folders unless a rule allows it, and git and T3 do both. T3 takes a free port by itself, so the ports
    # the kernel gives out stay open. The services of the internet and the T3 server of this machine listen below them.
    if sys.platform != "linux" or os.uname().machine not in ("x86_64", "aarch64"):
        raise RuntimeError("Run the scheduler trial on Linux x86-64 or ARM64 with Landlock TCP support.")
    libc = ctypes.CDLL(None, use_errno=True)
    pair = ctypes.c_uint64 * 2

    def require(rc):
        if rc < 0:
            raise OSError(ctypes.get_errno(), os.strerror(ctypes.get_errno()))
        return rc

    bind, connect = 1, 2  # LANDLOCK_ACCESS_NET_BIND_TCP, LANDLOCK_ACCESS_NET_CONNECT_TCP
    refer = 1 << 13  # LANDLOCK_ACCESS_FS_REFER
    rules = require(libc.syscall(444, pair(refer, bind | connect), 16, 0))  # landlock_create_ruleset
    slash = os.open("/", os.O_PATH)
    require(libc.syscall(445, rules, 1, struct.pack("=Qi", refer, slash), 0))  # LANDLOCK_RULE_PATH_BENEATH
    os.close(slash)
    first, last = map(int, Path("/proc/sys/net/ipv4/ip_local_port_range").read_text().split())
    for port in (0, *range(first, last + 1)):
        require(libc.syscall(445, rules, 2, pair(bind if port == 0 else bind | connect, port), 0))  # LANDLOCK_RULE_NET_PORT
    require(libc.prctl(38, 1, 0, 0, 0))  # PR_SET_NO_NEW_PRIVS
    require(libc.syscall(446, rules, 0))  # landlock_restrict_self
    os.close(rules)
    # What outlives the server becomes a child of this process, which `stop_all` ends.
    require(libc.prctl(36, 1, 0, 0, 0))  # PR_SET_CHILD_SUBREAPER
    os.chdir(home)
    bin_dir.mkdir()
    for name in ["node", "jq", "t3", "age"]:
        (bin_dir / ("server" if name == "t3" else name)).symlink_to(Path(shutil.which(name)).resolve())
    os.environ.clear()
    os.environ.update(
        HOME=str(home), T3CODE_HOME=str(base), T3CODE_WORKFLOWS=str(workflows),
        TMPDIR=str(home), PATH=f"{bin_dir}:/usr/bin:/bin", USER="trial",
        T3CODE_HOST="127.0.0.1", GIT_CONFIG_NOSYSTEM="1",
        T3CODE_AUTO_BOOTSTRAP_PROJECT_FROM_CWD="false",
        T3CODE_TELEMETRY_ENABLED="false", T3CODE_OTEL_SDK_DISABLED="true",
    )
    (base / "userdata").mkdir(parents=True)
    (base / "userdata/settings.json").write_text('{"workflowsEnabled":true}')

    def tool(name, body):
        file = bin_dir / name
        file.write_text("#!/bin/sh\nset -eu\n" + body + "\n")
        file.chmod(0o700)

    gh = shlex.quote(str(source / "tests/trial/gh.mjs"))
    tool("gh", f'exec flock "$HOME/github.json" node {gh} "$@"')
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


def install():
    """The workflows as an installation copies them, with the doubles beside the folder T3 loads."""
    shutil.copytree(source / "workflows", workflows)
    (base / "tests/trial").mkdir(parents=True)
    shutil.copy(source / "tests/trial/fakes.mjs", base / "tests/trial")

    def replace(file, original, text, first=""):
        script = workflows / "src" / file
        code = script.read_text()
        assert code.count(original) == 1, (file, original)
        script.write_text(first + code.replace(original, text))

    def inject(file, original, fake, exported):
        replace(file, original, fake, f'import {{ {exported} }} from "../../../tests/trial/fakes.mjs";\n')

    inject("sessions/brief.mjs", "T3.agent.try(", "agent(runId, ", "agent")
    inject("runs/runs.mjs", "T3.start(", "dispatch(", "dispatch")
    inject("engine/step.mjs", "T3.step(", "withCrash(", "withCrash")
    # The played sessions take no time. Runs that wait for each other look sooner than they do for real ones.
    replace("runs/runs.mjs", "look: 5000", "look: 500")
    replace("runs/ownership.mjs", '"30 seconds"', '"3 seconds"')


def configure(more=""):
    """The settings file of the person who runs the workflows: an edit replaces it whole."""
    settings.parent.mkdir(parents=True, exist_ok=True)
    draft = settings.with_suffix(".new")
    draft.write_text(f'[commands]\nidentity = "~/key"\n\n[commands.repositories]\n"o/shop" = "~/o/shop"\n\n{more}')
    draft.replace(settings)


def projects():
    run("ssh-keygen", "-q", "-t", "ed25519", "-N", "", "-f", home / "key")
    configure()
    run("git", "config", "--global", "user.name", "Trial")
    run("git", "config", "--global", "user.email", "trial@example.org")
    ci = 'test -s orders && git rev-parse HEAD >> "$HOME/ci"'
    stack = {
        "stack-up": 'echo up >> "$HOME/stand"; test -e "$HOME/access" || { echo "Access required" >&2; exit 75; }',
        "stack-down": 'echo down >> "$HOME/stand"',
        "stack-e2e": 'test -s orders && echo e2e >> "$HOME/stand"',
    }
    shared = {
        "platform.toml": 'repositoriesPath = "../.."\n\n[repositories]\napi = "o/api"\n',
        "trusted-users.toml": 'github = ["owner"]\n',
    }
    for repo, scripts, documents in [(shop, {"ci": ci, **stack}, shared), (api, {"ci": ci}, {})]:
        (repo / "engineering").mkdir(parents=True)
        run("git", "init", "-qb", "main", cwd=repo)
        (repo / "t3.json").write_text(json.dumps({"scripts": [{"name": k, "command": v} for k, v in scripts.items()]}))
        for name, text in documents.items():
            (repo / "engineering" / name).write_text(text)
        run("git", "add", ".", cwd=repo)
        run("git", "commit", "-qm", "test: create project", cwd=repo)
        run("git", "clone", "-q", "--bare", repo, f"{repo}.git")
        run("git", "remote", "add", "origin", f"{repo}.git", cwd=repo)
        run("git", "fetch", "-q", "origin", cwd=repo)


def wait_for(get, ready, seconds=100):
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        value = get()
        if ready(value):
            return value
        time.sleep(0.25)
    raise TimeoutError(str(value)[:1500])


def start():
    with (home / "server.log").open("a") as log:
        server = subprocess.Popen(
            ["t3", "serve", "--host", "127.0.0.1", "--no-browser", str(shop)],
            cwd=home, stdout=log, stderr=subprocess.STDOUT, start_new_session=True,
        )

    def listening():
        assert server.poll() is None, "Server failed, see server.log"
        runtime = base / "userdata/server-runtime.json"
        if not runtime.exists():
            return False
        bound = json.loads(runtime.read_text())
        assert bound["pid"] != server.pid or bound["host"] == "127.0.0.1", bound
        return bound["pid"] == server.pid

    wait_for(listening, bool, 20)
    return server


def crash(server):
    server.kill()
    server.wait(timeout=8)


def children():
    """The processes under this one, however deep, by /proc."""
    parents = {}
    for stat in Path("/proc").glob("[0-9]*/stat"):
        try:
            state, parent = stat.read_text().rsplit(")", 1)[1].split()[:2]
        except (FileNotFoundError, ProcessLookupError):
            continue  # it ended meanwhile
        if state != "Z":
            parents[int(stat.parent.name)] = int(parent)
    found = {os.getpid()}
    while more := {pid for pid, parent in parents.items() if parent in found} - found:
        found |= more
    return found - {os.getpid()}


def stop_all():
    """Ends every process the trial started: the server first by its own shutdown, then whatever is left of it."""
    deadline = time.monotonic() + 8
    asked = signal.SIGTERM
    while left := children():
        for pid in left:
            try:
                os.kill(pid, asked)
            except ProcessLookupError:
                pass
        time.sleep(0.2)
        asked = signal.SIGKILL if time.monotonic() > deadline else 0
