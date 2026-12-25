"""The world of one scenario: a T3 server under the scenario's own HOME, the kernel's limits on the network, the played
tools and the projects. scheduler.py gives the process of each scenario an empty HOME."""

import ctypes
import json
import os
from pathlib import Path
import shlex
import shutil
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
bin_dir = home / "bin"
settings = home / ".config/t3-workflows/settings.toml"
server = None  # the process of `start`
# The product: its platform and the one member that engineering/platform.toml names. The member is a product of its own
# for a run that starts there.
shop = home / "o/shop"
api = home / "o/api"


def together(*commands, cwd=home, **env):
    """What each of the commands prints. They run at the same time."""
    started = [subprocess.Popen(args, cwd=cwd, env={**os.environ, **env}, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
               for args in commands]
    said = []
    for args, process in zip(commands, started):
        stdout, stderr = process.communicate()
        if process.returncode:
            raise RuntimeError(f"{shlex.join(map(str, args))} in {cwd} exited {process.returncode}: {stderr or stdout}")
        said.append(stdout.strip())
    return said


def run(*args, **options):
    return together(args, **options)[0]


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
    for name in ["node", "jq", "t3", "age"]:
        (bin_dir / ("server" if name == "t3" else name)).symlink_to(Path(shutil.which(name)).resolve())
    for tool in (source / "tests/trial/bin").iterdir():
        shutil.copy(tool, bin_dir)
    os.environ.update(
        TRIAL_DOUBLES=str(base / "tests/trial"), T3CODE_HOME=str(base), T3CODE_WORKFLOWS=str(workflows),
        PATH=f"{bin_dir}:/usr/bin:/bin", USER="trial",
        T3CODE_HOST="127.0.0.1", GIT_CONFIG_NOSYSTEM="1",
        T3CODE_AUTO_BOOTSTRAP_PROJECT_FROM_CWD="false",
        T3CODE_TELEMETRY_ENABLED="false", T3CODE_OTEL_SDK_DISABLED="true",
    )
    (base / "userdata").mkdir(parents=True)
    (base / "userdata/settings.json").write_text('{"workflowsEnabled":true}')


def install():
    """The workflows as an installation copies them, with the doubles beside the folder T3 loads.

    From here on the scenario reads nothing of the checkout, where somebody can be at work."""
    shutil.copytree(source / "workflows", workflows)
    for folder in ("trial", "support"):
        shutil.copytree(source / "tests" / folder, base / "tests" / folder)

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
    inject("runs/ownership.mjs", "T3.sleep(", "nap(", "nap")
    # The played sessions take no time. Runs that wait for each other look sooner than they do for real ones.
    replace("runs/runs.mjs", "look: 5000", "look: 100")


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
    scripts = {
        "ci": 'test -s orders && git rev-parse HEAD >> "$HOME/ci"',
        "stack-up": 'echo up >> "$HOME/stand"; test -e "$HOME/access" || { echo "Access required" >&2; exit 75; }',
        "stack-down": 'echo down >> "$HOME/stand"',
        "stack-e2e": 'test -s orders && echo e2e >> "$HOME/stand"',
    }
    trusted = {"trusted-users.toml": 'github = ["owner"]\n'}
    platform = {"platform.toml": 'repositoriesPath = "../.."\n\n[repositories]\napi = "o/api"\n'}
    for repo, documents in [(shop, {**trusted, **platform}), (api, trusted)]:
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


def start():
    """Starts the server on the data of the scenario and waits until it listens."""
    global server
    shutil.rmtree(base / "caches", ignore_errors=True)  # so that `offer_models` sees what this start finds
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

    wait_for(listening)
    offer_models()


def crash():
    server.kill()
    server.wait()
