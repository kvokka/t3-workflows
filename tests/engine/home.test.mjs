// The home that every test file gets (tests/support/runtime.mjs), which keeps the data and the Git settings of whoever runs the tests out.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import "../support/environment.mjs";

const at = (path) => JSON.stringify(new URL(path, import.meta.url));

test("a test reads neither the T3 folder of its person nor one from their environment, and leaves no home behind", () => {
  const person = mkdtempSync(join(tmpdir(), "person-"));
  try {
    for (const name of [".t3", "server", ".config", "tmp"]) mkdirSync(join(person, name));
    const [said] = execFileSync(process.execPath, ["--input-type=module", "-e", `
      import ${at("../support/runtime.mjs")};
      const { t3Path } = await import(${at("../../workflows/src/engine/files.mjs")});
      const { settingsPath } = await import(${at("../../workflows/src/settings/file.mjs")});
      const { homedir } = await import("node:os");
      console.log(JSON.stringify({ home: homedir(), read: [t3Path("userdata"), settingsPath()] }));
    `], { encoding: "utf8", env: { PATH: process.env.PATH, TMPDIR: join(person, "tmp"), HOME: person, T3CODE_HOME: join(person, "server"), XDG_CONFIG_HOME: join(person, ".config") } }).split("\n");
    const seen = JSON.parse(said); // the report of Node on a file without a test follows
    assert.ok(seen.home.startsWith(join(person, "tmp/")), seen.home);
    for (const path of seen.read) assert.ok(path.startsWith(`${seen.home}/`), path);
    assert.ok(!existsSync(seen.home));
  } finally {
    rmSync(person, { recursive: true });
  }
});

test("a test that a hook of Git starts leaves the index and the author of the caller alone", () => {
  const caller = mkdtempSync(join(tmpdir(), "caller-"));
  try {
    // The person who runs the tests can have rules of their own for every repository.
    mkdirSync(join(caller, "home/.config/git"), { recursive: true });
    writeFileSync(join(caller, "home/.config/git/ignore"), "notes\n");
    const env = { ...process.env, HOME: join(caller, "home"), XDG_CONFIG_HOME: join(caller, "home/.config") };
    const git = (...args) => execFileSync("git", ["-c", "user.name=o", "-c", "user.email=o@example.org", ...args], { cwd: caller, encoding: "utf8", env: { ...env, GIT_CONFIG_NOSYSTEM: "1", XDG_CONFIG_HOME: join(caller, "none") } }).trim();
    git("init", "-q");
    writeFileSync(join(caller, "notes"), "mine");
    git("add", "notes");
    const said = execFileSync(process.execPath, ["--input-type=module", "-e", `
      import ${at("../support/runtime.mjs")};
      const { sandbox } = await import(${at("../support/repos.mjs")});
      const { git } = await import(${at("../support/runtime.mjs")});
      const { repo, cleanup } = sandbox("caller");
      console.log(git(repo("shop", { files: { notes: "theirs" } }), "log", "--format=%cn"));
      cleanup();
    `], { encoding: "utf8", env: { ...env, GIT_INDEX_FILE: join(caller, ".git/index"), GIT_COMMITTER_NAME: "Octocat" } });
    assert.deepEqual([git("diff", "--cached", "--name-only"), said.split("\n")[0]], ["notes", "t"]);
  } finally {
    rmSync(caller, { recursive: true });
  }
});
