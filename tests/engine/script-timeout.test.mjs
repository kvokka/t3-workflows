// How a command of a project ends: by itself, at its limit with its whole process group, or with more output than is kept.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { after, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { sandbox } from "../support/repos.mjs";
import "../support/runtime.mjs";

const { execSeconds, runScript } = await import("../../workflows/src/engine/exec.mjs");
const { dir: tmp, cleanup } = sandbox("script-timeout");
const cwd = join(tmp, "o", "project");
mkdirSync(cwd, { recursive: true });
const start = `sh -c "trap '' TERM; exec sleep 60" & echo $! > child.pid`;
const alive = (pid) => {
  try {
    return !/^State:\s+Z/m.test(readFileSync(`/proc/${pid}/status`, "utf8"));
  } catch (cause) {
    if (cause.code === "ENOENT") return false;
    throw cause;
  }
};
after(cleanup);

test("transfers, checkouts and commits with hooks get more time than a local read", () => {
  assert.deepEqual([["git", ["push"]], ["git", ["commit"]], ["gh", ["api"]], ["git", ["rev-parse"]], ["t3", ["thread"]]]
    .map(([file, args]) => execSeconds(file, args)), [600, 600, 600, 60, 60]);
});

test("capturing timeout diagnostics preserves SIGPIPE in project commands", async () => {
  const broken = await runScript("kill -PIPE $$; exit 0", cwd).run();
  assert.equal(broken.code, 141);
  assert.equal(broken.timedOut, false);
});

test("a signal that ends the script before its budget is no timeout, and the shell's diagnostic stays with the command output", async () => {
  for (const log of [undefined, join(tmp, "ci.log")]) {
    const killed = await runScript("kill -KILL $$", cwd, { seconds: 3, log }).run();
    assert.equal(killed.code, 137);
    assert.equal(killed.timedOut, false);
    assert.ok((log ? readFileSync(log, "utf8") : killed.out).trim());
  }
});

test("the service inherits both output streams, and only a script cut short takes its service down with it", async () => {
  for (const [end, code] of [["wait", null], ["exit 0", 0], ["echo diagnostic >&2; exit 124", 124], ["exit 137", 137]]) {
    const result = await runScript(`${start}; ${end}`, cwd, { seconds: 1 }).run();
    const pid = Number(readFileSync(join(cwd, "child.pid"), "utf8"));
    try {
      if (code === null) {
        assert.ok([124, 137].includes(result.code));
        assert.equal(result.timedOut, true);
        for (let i = 0; alive(pid) && i < 50; i++) await delay(10);
        assert.equal(alive(pid), false, `child ${pid} still runs after ${JSON.stringify(result)}`);
      } else {
        assert.equal(result.code, code);
        assert.equal(result.timedOut, false);
        assert.equal(alive(pid), true);
        execFileSync("flock", ["-n", cwd, "true"]); // The service must not keep the writer lock.
      }
    } finally {
      if (alive(pid)) process.kill(pid, "SIGKILL");
    }
  }
});

test("a folder that is missing is reported as it is, not as a timeout", async () => {
  const missing = await runScript("true", join(cwd, "missing")).run();
  assert.equal(missing.timedOut, false);
  assert.match(missing.out, /ENOENT/);
});

test("a wrapper that cannot start the script fails, where a log is kept as well: that is no result of the project's CI", async () => {
  const { PATH } = process.env;
  const log = join(tmp, "unstarted.log");
  try {
    process.env.PATH = join(tmp, "bin");
    mkdirSync(process.env.PATH, { recursive: true });
    symlinkSync(PATH.split(delimiter).map((folder) => join(folder, "sh")).find((file) => existsSync(file)), join(tmp, "bin/sh"));
    await assert.rejects(runScript("true", cwd, { log }).run(), /Could not run the script in .*project: .*flock/);
  } finally {
    process.env.PATH = PATH;
  }
  await assert.rejects(runScript("true", join(cwd, "missing"), { log }).run(), /Could not run the script.*its folder is gone/);
});

test("a script gets the server's environment without its credentials", async () => {
  const given = { GITHUB_TOKEN: "synthetic", NPM_AUTH_TOKEN: "synthetic", AWS_SECRET_ACCESS_KEY: "synthetic", OPENAI_API_KEY: "synthetic", SIGNING_KEY: "synthetic",
    DB_PASSWORD: "synthetic", SSH_AUTH_SOCK: "/agent", KEYBOARD: "us", CARGO_HOME: "/cargo" };
  Object.assign(process.env, given);
  try {
    const { stdout } = await runScript("env", cwd).run();
    assert.doesNotMatch(stdout, /synthetic/);
    for (const line of ["SSH_AUTH_SOCK=/agent", "KEYBOARD=us", "CARGO_HOME=/cargo"]) assert.ok(stdout.includes(line), line);
  } finally {
    for (const name of Object.keys(given)) delete process.env[name];
  }
});

test("a secret given to a script is gone from its result and its kept files, also where it lies across two reads of the file", async () => {
  const secret = "synthetic-secret-value";
  const keep = { folder: join(tmp, "kept"), name: "stack-build" };
  const before = (64 << 10) - 10; // the size of a read, but for the start of the secret
  const ran = await runScript(`head -c ${before} /dev/zero | tr '\\0' x; printf '%s после\\n' "$SECRET"; echo "https://x:$SECRET@host" >&2; exit 1`,
    cwd, { env: { ...process.env, SECRET: secret }, secrets: ["SECRET"], keep }).run();
  const files = ["out", "log"].map((end) => readFileSync(join(keep.folder, `stack-build.${end}`), "utf8"));
  assert.equal(files[0], `${"x".repeat(before)}[secret] после\n`);
  assert.equal(files[1], "https://x:[secret]@host\n");
  assert.doesNotMatch(JSON.stringify(ran), new RegExp(secret));
  assert.match(ran.out, /\[secret\] после/);
});

test("a secret in the form of JSON or of an address is gone from a kept file as well, in whatever alphabet", async () => {
  const secret = 'synthetic "value"/λ';
  const keep = { folder: join(tmp, "forms"), name: "stack-build" };
  await runScript(`printf '%s\\n' '${JSON.stringify(secret)}' 'https://host/?p=${encodeURIComponent(secret)}'`, cwd, { env: { ...process.env, SECRET: secret }, secrets: ["SECRET"], keep }).run();
  assert.equal(readFileSync(join(keep.folder, "stack-build.out"), "utf8"), '"[secret]"\nhttps://host/?p=[secret]\n');
});

// The environment of a server that finds the shell script `script` as its Bun.
const bunAs = (script) => {
  const bin = mkdtempSync(join(tmp, "bin-"));
  writeFileSync(join(bin, "bun"), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  return { ...process.env, PATH: `${bin}:${process.env.PATH}` };
};

test("a single log of a script with a secret has both streams without it, or a warning", async () => {
  const log = join(tmp, "combined.log");
  const { code } = await runScript('echo "cause $SECRET"; echo detail >&2; exit 9', cwd, { log, env: { ...process.env, SECRET: "synthetic-secret" }, secrets: ["SECRET"] }).run();
  assert.deepEqual([code, readFileSync(log, "utf8")], [9, "cause [secret]\ndetail\n"]);
  const lost = await runScript("true", cwd, { log, env: { ...bunAs("exit 1"), SECRET: "synthetic-secret" }, secrets: ["SECRET"] }).run();
  assert.match(lost.warning, /it is lost/);
});

test("an output that cannot be written without its secret is told as lost, and no part of it counts as the whole", async () => {
  const keep = { folder: join(tmp, "short"), name: "stack-build" };
  const ran = await runScript('head -c 4096 /dev/zero | tr "\\0" x; echo "build failed $SECRET" >&2; exit 3', cwd,
    { keep, env: { ...bunAs(`ulimit -c 0; ulimit -f 1; PATH='${process.env.PATH}'; exec bun "$@"`), SECRET: "synthetic-secret" }, secrets: ["SECRET"] }).run();
  assert.deepEqual([ran.code, ran.stdout], [3, ""]);
  assert.match(ran.warning, /^The output of the script could not be written without its credentials, so it is lost\.$/);
  assert.match(ran.out, /build failed \[secret\]/);
  assert.deepEqual(readdirSync(keep.folder), ["stack-build.log"]);
});

test("an output past the capture limit fails the script and says so", async () => {
  // A sparse output file crosses the capture limit without writing a large test fixture.
  const noisy = await runScript("truncate --size=128M /dev/stderr", cwd).run();
  assert.notEqual(noisy.code, 0);
  assert.match(noisy.out.slice(-100), /output exceeded/);
});
