"""The world of one scenario: a T3 server under the scenario's own HOME, the kernel's limits on the network, the played
tools and the projects. scheduler.py gives the process of each scenario an empty HOME."""

import contextlib
import ctypes
import json
import os
from pathlib import Path
import shlex
import shutil
import signal
import sqlite3
import struct
import subprocess
import sys

from limit import wait_for
from processes import MARK

source = Path(__file__).resolve().parents[2]
# What a scenario writes, such as the global Git settings, goes where the environment says. So it runs in no other than
# the one that scheduler.py gives it.
assert os.environ.keys() <= {"HOME", "TMPDIR", "PATH", "LC_CTYPE", MARK} and MARK in os.environ, "Start it with scheduler.py"
home = Path(os.environ["HOME"])
base = home / "server-data"
workflows = base / "workflows"
DATABASE = "userdata/statev2.sqlite"  # in `base`: what T3 keeps, the journal of the runs among it
bin_dir = home / "bin"
settings = home / ".config/t3-workflows/settings.toml"
shared = home.parent / "shared"  # what the scenarios of a trial have in common (`share`)
process = None  # the T3 server at work
# The product: its platform and the one member that engineering/platform.toml names. The member is a product of its own
# for a run that starts there.
shop = home / "o/shop"
api = home / "o/api"


def run(*args, cwd=home, **env):
    """What the command prints."""
    ended = subprocess.run(args, cwd=cwd, env={**os.environ, **env}, capture_output=True, text=True)
    if ended.returncode:
        raise RuntimeError(f"{shlex.join(map(str, args))} in {cwd} exited {ended.returncode}: {ended.stderr or ended.stdout}")
    return ended.stdout.strip()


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
    os.chdir(home)
    bin_dir.mkdir()
    for name in ["bun", "jq", "t3", "age", "mise"]:
        (bin_dir / ("server" if name == "t3" else name)).symlink_to(Path(shutil.which(name)).resolve())
    (bin_dir / "python3").symlink_to(sys.executable)
    for tool in (source / "tests/trial/bin").iterdir():
        shutil.copy(tool, bin_dir / tool.stem)
    os.environ.update(
        T3CODE_HOME=str(base),
        PATH=f"{bin_dir}:/usr/bin:/bin", USER="trial",
        # T3 asks the login shell of its user for the PATH and waits for it. Without a name it takes the one of the person
        # who runs the trial. With their Zsh that took a fifth of a start.
        SHELL="/bin/bash",
        T3CODE_HOST="127.0.0.1", GIT_CONFIG_NOSYSTEM="1",
        T3CODE_AUTO_BOOTSTRAP_PROJECT_FROM_CWD="false",
        GITHUB_TOKEN="synthetic-token",
        T3CODE_TELEMETRY_ENABLED="false", T3CODE_OTEL_SDK_DISABLED="true",
    )
    (base / "userdata").mkdir(parents=True)
    (base / "userdata/settings.json").write_text('{"workflowsEnabled":true}')
    # T3 keeps its compiled code here and uses it from its second start on.
    cache = home / ".cache/t3code/compile-cache"
    cache.parent.mkdir(parents=True)
    cache.symlink_to(shared / "compile-cache")


def install():
    """The workflows where T3 looks for them, as a clone lies there after an installation, with the doubles in its tests.

    From here on the scenario reads nothing of the checkout, where somebody can be at work."""
    for folder in ("src", "bin", "prompts", "node_modules/smol-toml", "tests/trial", "tests/support"):
        shutil.copytree(source / folder, workflows / folder)
    for file in ("package.json", *(entry.name for entry in source.glob("[!.]*.mjs"))):
        shutil.copy(source / file, workflows)

    def replace(file, original, text, first=""):
        script = workflows / "src" / file
        code = script.read_text()
        assert original in code, (file, original)
        script.write_text(first + code.replace(original, text))

    def inject(file, original, fake, exported):
        replace(file, original, fake, f'import {{ {exported} }} from "../../tests/trial/fakes.mjs";\n')

    inject("sessions/brief.mjs", "T3.agent.try(", "agent(runId, ", "agent")
    inject("runs/runs.mjs", "T3.start(", "dispatch(", "dispatch")
    inject("engine/step.mjs", "T3.step(", "withCrash(", "withCrash")
    inject("runs/ownership.mjs", "T3.sleep(", "nap(", "nap")
    # The played sessions take no time. Runs that wait for each other look sooner than they do for real ones.
    replace("runs/runs.mjs", "look: 5000", "look: 100")


def play_github():
    """Starts the played GitHub, which stays when the T3 server crashes."""
    with (home / "github.log").open("w") as log:
        subprocess.Popen(["bun", workflows / "tests/trial/gh.mjs"], cwd=home, stdout=log, stderr=log, start_new_session=True)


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
    tasks = """[check]
run = 'test -s orders && git rev-parse HEAD >> "$HOME/ci"'
["stand:up"]
run = 'echo up >> "$HOME/stand"; test -e "$HOME/access" || { echo "Access required" >&2; exit 75; }'
["stand:down"]
run = 'echo down >> "$HOME/stand"'
"""
    scripts = [
        {"name": "stack-build", "command": 'echo "built with $GITHUB_TOKEN"'},
        {"name": "stack-e2e", "command": 'test -s orders && echo e2e >> "$HOME/stand"'},
    ]
    trusted = {"trusted-users.toml": 'github = ["owner"]\n'}
    platform = {"platform.toml": 'repositoriesPath = "../.."\n\n[repositories]\napi = "o/api"\n'}
    for repo, documents in [(shop, {**trusted, **platform}), (api, trusted)]:
        (repo / "engineering").mkdir(parents=True)
        run("git", "init", "-qb", "main", cwd=repo)
        (repo / "mise.toml").write_text('[task_config]\nincludes = ["tasks.toml"]\n')
        (repo / "tasks.toml").write_text(tasks)
        if repo == shop:
            (repo / "t3.json").write_text(json.dumps({"scripts": scripts}))
        for name, text in documents.items():
            (repo / "engineering" / name).write_text(text)
        run("git", "add", ".", cwd=repo)
        run("git", "commit", "-qm", "test: create project", cwd=repo)
        run("git", "clone", "-q", "--bare", repo, f"{repo}.git")
        run("git", "remote", "add", "origin", f"{repo}.git", cwd=repo)
        run("git", "fetch", "-q", "origin", cwd=repo)


def offer_models():
    """Replaces what T3 found out about the clients of the roles: here they are installed and offer the models.

    T3 looks for its clients once it starts, and finds none that works on the PATH of a scenario. It writes what it found
    twice, at last with its advice on the version, and looks again only long after the scenario."""
    offers = {
        "claudeAgent": ("effort", {"claude-opus-5-6": ["opus"], "claude-sonnet-5-6": ["sonnet"]}),
        "codex": ("reasoningEffort", {"gpt-6.3-astra": [], "gpt-6.1-terra": []}),
    }
    for instance, (option, models) in offers.items():
        file = base / "caches" / f"{instance}.json"
        wait_for(lambda: file.exists() and "versionAdvisory" in json.loads(file.read_text()))
        efforts = {"id": option, "type": "select", "options": [{"id": level} for level in ("low", "medium", "high")]}
        draft = file.with_suffix(".new")
        draft.write_text(json.dumps({
            "instanceId": instance, "driver": instance, "enabled": True, "installed": True, "status": "ready",
            "auth": {"status": "authenticated"}, "checkedAt": "2026-01-01T00:00:00.000Z",
            "models": [{"slug": slug, "aliases": aliases, "isCustom": False, "capabilities": {"optionDescriptors": [efforts]}}
                       for slug, aliases in models.items()],
        }))
        draft.replace(file)


def serve(*projects):
    """Starts the server on the data of the scenario and waits until it listens."""
    global process
    with (home / "server.log").open("a") as log:
        process = subprocess.Popen(
            ["t3", "serve", "--host", "127.0.0.1", "--no-browser", *map(str, projects)],
            cwd=home, stdout=log, stderr=subprocess.STDOUT, start_new_session=True,
        )

    def listening():
        assert process.poll() is None, "Server failed, see server.log"
        runtime = base / "userdata/server-runtime.json"
        if not runtime.exists():
            return False
        bound = json.loads(runtime.read_text())
        assert bound["pid"] != process.pid or bound["host"] == "127.0.0.1", bound
        return bound["pid"] == process.pid

    wait_for(listening)


def share():
    """Runs a server once and keeps what each new one would do again: its compiled code and its migrated database.

    Together they take a third of the processor time of a first start."""
    (shared / "compile-cache").mkdir(parents=True)
    serve()
    process.send_signal(signal.SIGTERM)
    process.wait()
    with contextlib.closing(sqlite3.connect(base / DATABASE)) as db:
        db.execute("VACUUM INTO ?", (str(shared / "database"),))


def start(*, again=False):
    """Starts the server with the projects of the scenario, `again` after a crash."""
    if not again:
        shutil.copy(shared / "database", base / DATABASE)
    shutil.rmtree(base / "caches", ignore_errors=True)  # so that `offer_models` sees what this start finds
    serve(shop)
    offer_models()


def crash():
    process.kill()
    process.wait()
