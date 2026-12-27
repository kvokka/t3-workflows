// The home that every test file gets (tests/support/runtime.mjs), which keeps the data of whoever runs the tests out.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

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
