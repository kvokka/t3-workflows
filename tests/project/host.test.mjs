// What a run needs of its machine, found missing before the first session: the programs it starts, an author for its
// commits, and access to push.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { afterEach, test } from "node:test";
import { sandbox, useMise } from "../support/repos.mjs";
import { commands, git, records } from "../support/runtime.mjs";

const { placeOf } = await import("../../src/loop/setup.mjs");
const { checkOrigin, checkPushAddress, hostOf } = await import("../../src/project/host.mjs");
const { worktreeOf } = await import("../../src/runs/worktrees.mjs");
const { TESTED } = await import("../../src/project/programs.mjs");

const { PATH } = process.env;
afterEach(() => {
  process.env.PATH = PATH;
  commands.on = null;
});
const REAL = PATH.split(delimiter);
// A project with an origin, on a machine that has the programs `names` and no others. `play` adds one that a script plays.
const machine = (t, names = COMMON) => {
  const { dir, repo, cleanup } = sandbox("host");
  t.after(cleanup);
  const project = repo("shop", { origin: true });
  const bin = join(dir, "bin");
  mkdirSync(bin);
  const add = (...more) => more.forEach((name) =>
    symlinkSync(REAL.map((folder) => join(folder, name)).find((file) => existsSync(file)), join(bin, name)));
  const play = (name, script) => {
    rmSync(join(bin, name), { force: true });
    writeFileSync(join(bin, name), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  };
  add("sh", "cat", ...names);
  play("t3", "echo --messages --json");
  play("gh", 'test "$1" = --version && echo gh version 2.200.0 || echo parent, blockedBy, subIssues');
  process.env.PATH = bin;
  return { add, bin, dir, project, play };
};
const COMMON = ["git", "tail", "flock", "timeout", "bun", "true"];
const lacks = (name, why) => new RegExp(`${name} ${why}.*\\. Tested with ${name} ${TESTED[name].replaceAll(".", "\\.")}: https:\\S+install\\.md#requirements$`);

test("a machine with everything passes, asks for gh and the key only where a run uses them, and pushes nothing", async (t) => {
  const { bin, dir, project } = machine(t);
  // The T3 server runs outside of any repository.
  const from = process.cwd();
  t.after(() => process.chdir(from));
  process.chdir(dir);
  const ready = (needs) => hostOf([project], needs).run();
  assert.equal(await ready({}), "commits by t <t@example.org>");
  await ready({ pushes: true, github: true });
  process.env.PATH = PATH;
  assert.equal(git(`${project}.git`, "for-each-ref", "--format=%(refname)"), "refs/heads/main");
  process.env.PATH = bin;
  // A run that writes nothing on GitHub has nothing to seal.
  await ready({ identity: "/no/key" });
  rmSync(join(bin, "gh"));
  await ready({});
  await assert.rejects(ready({ github: true }), lacks("gh", "is not on the PATH of the T3 server"));
});

test("programs that are missing are named together, each with the tested version", async (t) => {
  const { bin, project } = machine(t);
  for (const name of ["flock", "t3"]) rmSync(join(bin, name));
  await assert.rejects(hostOf([project], {}).run(), ({ message }) => {
    for (const name of ["flock", "t3"]) assert.ok(message.includes(`${name} is not on the PATH of the T3 server. Tested with ${name} ${TESTED[name]}: `), message);
    return true;
  });
});

test("a program without what a run gives it or reads from it is named with its own version and the tested one", async (t) => {
  const { add, bin, project, play } = machine(t);
  const old = (help) => `test "$1" = --version && echo "a program 0.0.7-old" && exit; ${help}`;
  for (const [name, why] of [
    ["flock", "0\\.0\\.7 fails at `flock -n -E 100 --version`: unknown option -n"],
    ["timeout", "0\\.0\\.7 fails at `timeout --verbose --kill-after=1 5 true`: unknown option --verbose"],
    ["bun", "0\\.0\\.7 fails at `bun --config=/dev/null --no-env-file --print 1`: unknown option --config=/dev/null"],
    ["tail", "0\\.0\\.7 fails at `tail -c 1 /dev/null`: unknown option -c"],
    ["git", "0\\.0\\.7 does not know --write-tree of `git merge-tree`"],
    ["t3", "0\\.0\\.7 does not know --messages of `t3 thread show`"],
    ["gh", "0\\.0\\.7 does not know blockedBy, subIssues of `gh issue view`"],
  ]) {
    const kept = readFileSync(join(bin, name));
    play(name, old({ git: "exit 129", t3: "echo --json", gh: "echo title, parent" }[name] ?? 'echo "unknown option $1" >&2; exit 2'));
    await assert.rejects(hostOf([project], { github: true }).run(), lacks(name, why), name);
    if (COMMON.includes(name)) rmSync(join(bin, name)), add(name);
    else play(name, String(kept).split("\n").slice(1).join("\n"));
  }
});

test("the key of the settings is tried for everything a run does with it, without a passphrase", async (t) => {
  const { add, dir, project, play } = machine(t);
  const at = (name) => join(dir, name);
  // The real programs, behind scripts of their names: the tests play these two otherwise.
  const real = (name) => play(name, `exec ${REAL.map((folder) => join(folder, name)).find((file) => existsSync(file))} "$@"`);
  const make = (name, type, passphrase) => execFileSync("ssh-keygen", ["-q", "-t", type, "-N", passphrase, "-f", at(name)], { env: { ...process.env, PATH } });
  make("key", "ed25519", "");
  make("locked", "ed25519", "secret");
  make("strange", "ecdsa", "");
  const ready = (identity) => hostOf([project], { github: true, identity: at(identity) }).run();
  real("age");
  await assert.rejects(ready("key"), lacks("ssh-keygen", "is not on the PATH"));
  add("ssh");
  real("ssh-keygen");
  assert.equal(await ready("key"), "commits by t <t@example.org>");
  await assert.rejects(ready("locked"), lacks("ssh-keygen", "\\d\\S+ cannot read \\S+/locked, the key of commands\\.identity, without a passphrase: .*passphrase"));
  await assert.rejects(ready("gone"), lacks("ssh-keygen", "\\d\\S+ cannot read \\S+/gone, .*No such file"));
  await assert.rejects(ready("strange"), lacks("age", "\\d\\S+ cannot seal and open a text with \\S+/strange, .*unknown recipient type"));
  play("ssh-keygen", 'test "$1" = -y && echo ssh-ed25519 AAAA && exit; echo "unknown option -- Y" >&2; exit 1');
  await assert.rejects(ready("key"), lacks("ssh-keygen", "\\d\\S+ cannot sign a text with \\S+/key, .*unknown option -- Y"));
  // An RSA key of 8,192 bits gave 2,951 characters with OpenSSH 10.2.
  const signs = (length) => play("ssh-keygen", `test "$1" = -y && exec '${execFileSync("sh", ["-c", "command -v ssh-keygen"], { encoding: "utf8", env: { ...process.env, PATH } }).trim()}' "$@"; echo '${"A".repeat(length)}\\c'`);
  signs(3000);
  await ready("key");
  signs(3001);
  await assert.rejects(ready("key"), /^Error: The signatures of \S+\/key, the key of commands\.identity, are too long for a comment on GitHub\. Take an Ed25519 key, or an RSA key of at most 8,192 bits$/);
  play("age", "exit 127");
  real("ssh-keygen");
  await assert.rejects(ready("key"), lacks("age", "of an unknown version cannot seal"));
});

test("a repository without an author, or whose origin refuses a push, stops the run with the command that helps", async (t) => {
  const { dir, project } = machine(t);
  writeFileSync(process.env.GIT_CONFIG_GLOBAL, "[user]\n\tuseConfigOnly = true\n");
  await assert.rejects(hostOf([project], {}).run(), /no author for commits in .*git config --global user\.name/);
  writeFileSync(process.env.GIT_CONFIG_GLOBAL, "[user]\n\tuseConfigOnly = true\n[committer]\n\tname = t\n\temail = t@example.org\n");
  await assert.rejects(hostOf([project], {}).run(), /no author for commits in/);
  writeFileSync(process.env.GIT_CONFIG_GLOBAL, "[user]\n\tname = t\n\temail = t@example.org\n");
  // The scheme stands apart, or the link check takes the invented address for a link.
  git(project, "remote", "set-url", "origin", `${"file"}://octocat:secret@localhost${join(dir, "gone")}`);
  await hostOf([project], {}).run();
  await assert.rejects(hostOf([project], { pushes: true }).run(), ({ message }) => {
    assert.match(message, /^Git cannot push from .*shop to its origin: fatal: .*gone/);
    assert.doesNotMatch(message, /secret/);
    return true;
  });
});

test("a pre-push hook that refuses stops the run with what the hook said, and a run that pushes nothing never asks it", async (t) => {
  const { dir, project } = machine(t);
  const hook = (script) => writeFileSync(join(project, ".git/hooks/pre-push"), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  mkdirSync(join(project, ".git/hooks"), { recursive: true });
  hook(`cat > '${join(dir, "asked")}'\necho "Checking" >&2\necho "No push before the release" >&2\nexit 1`);
  await hostOf([project], {}).run();
  assert.ok(!existsSync(join(dir, "asked")));
  await assert.rejects(hostOf([project], { pushes: true }).run(),
    /^Error: The pre-push hook of .*shop refuses a push to its origin: Checking · No push before the release$/);
  assert.match(readFileSync(join(dir, "asked"), "utf8"), /^HEAD \w{40} refs\/heads\/t3-workflows\/access-check 0{40}\n$/);
  hook("exit 1");
  await assert.rejects(hostOf([project], { pushes: true }).run(), /refuses a push to its origin: it gave no reason$/);
  hook("exit 0");
  await hostOf([project], { pushes: true }).run();
  process.env.PATH = PATH;
  assert.equal(git(`${project}.git`, "for-each-ref", "--format=%(refname)"), "refs/heads/main");
});

test("the guide lists each program with the version that a failure names", () => {
  const guide = readFileSync(new URL("../../docs/install.md", import.meta.url), "utf8");
  const rows = [...guide.slice(guide.indexOf("## Requirements")).split("\n## ")[0].matchAll(/^\| (.+?) \| (.+?) \| /gm)];
  for (const [name, version] of Object.entries(TESTED)) {
    const row = rows.find(([, programs]) => programs.includes(`\`${name}\``)) ?? assert.fail(`no row for ${name}`);
    assert.ok(row[2].split(/[ ,]+/).includes(version), `${name} ${version}: ${row[0]}`);
  }
});

test("an origin that fails for a moment is asked again, and one that refuses is not", async (t) => {
  const { tipOf } = await import("../../src/git/source.mjs");
  const { dir, project, play } = machine(t);
  const head = git(project, "rev-parse", "HEAD");
  const real = REAL.map((folder) => join(folder, "git")).find((file) => existsSync(file));
  const [calls, faults, why] = ["calls", "faults", "why"].map((name) => join(dir, name));
  play("git", `case " $* " in *" ls-remote "*|*" push "*)
    echo >>'${calls}'
    if test "$(grep -c '' '${calls}')" -le "$(cat '${faults}')"; then cat '${why}' >&2; exit 128; fi ;;
  esac
  exec '${real}' "$@"`);
  symlinkSync(REAL.map((folder) => join(folder, "grep")).find((file) => existsSync(file)), join(dir, "bin/grep"));
  const http = (code) => `fatal: unable to access 'https://github.com/o/shop.git/': The requested URL returned error: ${code}\n`;
  const ssh = (cause) => `${cause}\nfatal: Could not read from remote repository.\n\nPlease make sure you have the correct access rights\nand the repository exists.\n`;
  const tries = async (look, count, said) => {
    writeFileSync(calls, "");
    writeFileSync(faults, `${count}`);
    writeFileSync(why, said);
    return [await look().catch(({ message }) => message), readFileSync(calls, "utf8").length];
  };
  for (const [look, answer] of [[() => tipOf(project, "main"), head], [() => hostOf([project], { pushes: true }).run(), "commits by t <t@example.org>"]]) {
    for (const [passing, refusal] of [
      [http(503), http(403)],
      [ssh("ssh: connect to host github.com port 22: Connection timed out"), ssh("git@github.com: Permission denied (publickey).")],
    ]) {
      assert.deepEqual(await tries(look, 2, passing), [answer, 3]);
      for (const [cause, count, attempts] of [[passing, 3, true], [refusal, 1, false]]) {
        const [said, all] = await tries(look, 9, cause);
        assert.ok(said.includes(cause.split("\n")[0].split(": ").at(-1)), said);
        assert.deepEqual([all, said.includes("(after 3 attempts)")], [count, attempts]);
      }
    }
  }
});

test("a worktree that has no author for commits, though the main checkout has one, starts no run", async (t) => {
  const { add, dir, project } = machine(t);
  const own = join(dir, "own");
  writeFileSync(own, "[user]\n\tname = t\n\temail = t@example.org\n");
  writeFileSync(process.env.GIT_CONFIG_GLOBAL, `[user]\n\tuseConfigOnly = true\n[includeIf "gitdir:${project}/.git"]\n\tpath = ${own}\n`);
  await hostOf([project], {}).run();
  writeFileSync(join(project, "t3.json"), JSON.stringify({ scripts: [{ name: "setup", command: "exit 3", runOnWorktreeCreate: true }] }));
  git(project, "add", "t3.json");
  git(project, "commit", "-qm", "chore: set up");
  add("mkdir", "rm");
  const make = () => worktreeOf(project, "epic/test", git(project, "rev-parse", "HEAD"), undefined, { id: "test" }).run();
  await assert.rejects(make(), /Git has no author for commits in \S+epic-test/);
  // Nor does it count as set up once a person has given one and taken the lock away.
  git(project, "worktree", "unlock", git(project, "worktree", "list", "--porcelain").match(/^worktree (.*epic-test)$/m)[1]);
  writeFileSync(process.env.GIT_CONFIG_GLOBAL, "[user]\n\tname = t\n\temail = t@example.org\n");
  await assert.rejects(make(), /setup in \S+epic-test exited 3/);
});

test("a push may go to the repository of the pull request under another name of its host, and to no other host with a repository of that name", async (t) => {
  const { play, project } = machine(t);
  git(project, "remote", "set-url", "origin", "https://github.com/o/shop.git");
  git(project, "remote", "set-url", "--push", "origin", "git@work:o/shop.git");
  for (const [host, passes] of [["github.com", true], ["ssh.github.com", true], ["mirror.example.org", false]]) {
    play("ssh", `test "$1 $2" = "-G work" && echo "user git" && echo "hostname ${host}"`);
    const checked = checkPushAddress(project);
    if (passes) await checked;
    else await assert.rejects(checked, /A push from \S+shop to its origin goes to git@work:o\/shop\.git, and its pull request belongs to https:\/\/github\.com\/o\/shop\.git/);
  }
});

test("a run holds on to the origin that it began with, whatever a step finds that runs again, and another run takes the new one", async (t) => {
  const { dir, project } = machine(t);
  const was = git(project, "remote", "get-url", "origin"), fork = join(dir, "fork.git");
  git(dir, "clone", "-q", "--bare", was, fork);
  const begin = (run) => hostOf([project], { pushes: true, run }).run();
  await begin("one");
  await checkOrigin("one", project).run();
  git(project, "remote", "set-url", "origin", fork);
  await begin("two");
  await checkOrigin("two", project).run();
  for (const again of [() => begin("one"), () => checkOrigin("one", project).run()]) await assert.rejects(again(), /The origin of \S+shop was \S+\/shop when the run began, and is \S+\/fork now/);
  git(project, "remote", "set-url", "origin", was);
  await checkOrigin("one", project).run();
  // The hook of a push can take minutes.
  writeFileSync(join(project, ".git/hooks/pre-push"), `#!/bin/sh\ngit remote set-url origin '${fork}'\n`, { mode: 0o755 });
  await assert.rejects(begin("three"), /The origin of \S+shop was \S+\/shop when the run began/);
});

test("a loop asks for an author in the checkout it works in, and an epic on the branch it switches that to", async (t) => {
  const { add, dir, project } = machine(t);
  add("mkdir", "rmdir");
  const linked = join(dir, "linked");
  git(project, "worktree", "add", "-qb", "work", linked);
  git(project, "config", "extensions.worktreeConfig", "true");
  writeFileSync(process.env.GIT_CONFIG_GLOBAL, "[user]\n\tuseConfigOnly = true\n");
  const named = (path) => { for (const [key, value] of [["name", "t"], ["email", "t@example.org"]]) git(path, "config", "--worktree", `user.${key}`, value); };
  const place = () => placeOf({ project, worktree: linked, task: "Work" }, undefined, "loop").run();
  named(project);
  await assert.rejects(place(), /Git has no author for commits in \S+linked/);
  git(project, "config", "--worktree", "--unset", "user.name");
  named(linked);
  assert.equal((await place()).worktree, linked);
  // The settings can give an author for one branch.
  records.clear();
  git(linked, "config", "--worktree", "--unset", "user.name");
  writeFileSync(join(dir, "main"), "[user]\n\tname = t\n");
  writeFileSync(process.env.GIT_CONFIG_GLOBAL, `[user]\n\tuseConfigOnly = true\n[includeIf "onbranch:work"]\n\tpath = ${join(dir, "main")}\n`);
  await assert.rejects(worktreeOf(project, "epic/test", git(project, "rev-parse", "HEAD"), linked, { id: "test" }).run(), /Git has no author for commits in \S+linked/);
});

test("only projects with mise tasks require mise on the server before a session", async (t) => {
  const { gateIn } = await import("../../src/project/scripts.mjs");
  const { project, play } = machine(t);
  useMise(project, 'check = "true"');
  await assert.rejects(gateIn(project, "HEAD"), /mise is not on the PATH/);
  play("mise", 'echo "old mise"');
  await assert.rejects(gateIn(project, "HEAD"), /does not know --continue-on-error/);
});
