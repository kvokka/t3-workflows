// The language of what the owner reads reaches a prompt and the rules it shares: `node lib/owner-language.test.mjs`.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import "./test-runtime.mjs";

const { readPrompts } = await import("./prompts.mjs");

test("a prompt and the shared rule it names take the owner's language of the installation", async () => {
  const root = mkdtempSync(join(tmpdir(), "owner-language-"));
  try {
    const flows = join(root, "o/flows");
    mkdirSync(join(flows, "one"), { recursive: true });
    mkdirSync(join(flows, "lib"));
    writeFileSync(join(flows, "one/brief.md"), "`note` in {{ownerLanguage}}.\n{{questionFormat}}\n");
    const brief = async () => (await readPrompts(pathToFileURL(join(flows, "one/")), ["brief"]).run()).brief;
    assert.match(await brief(), /^`note` in English\.\n[^]*Write the question in English\b/);
    writeFileSync(join(flows, "lib/owner-language.txt"), "Deutsch\n");
    const told = await brief();
    assert.match(told, /^`note` in Deutsch\.\n[^]*Write the question in Deutsch\b/);
    assert.doesNotMatch(told, /ownerLanguage|English/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
