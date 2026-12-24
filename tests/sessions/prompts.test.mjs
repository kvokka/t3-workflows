// The prompt loader: a shared rule fills every place that names it, and a slot without a value stops the brief.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import "../support/runtime.mjs";

const { fill, readPrompts } = await import("../../workflows/src/sessions/prompts.mjs");

test("a shared rule fills every place that names it", async () => {
  const dir = mkdtempSync(join(tmpdir(), "prompts-"));
  try {
    writeFileSync(join(dir, "twice.md"), "{{questionFormat}}\n---\n{{questionFormat}}");
    const { twice } = await readPrompts(pathToFileURL(`${dir}/`), ["twice"]).run();
    const [first, second] = twice.split("\n---\n");
    assert.ok(first && first === second && !first.includes("{{questionFormat}}"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a slot without a value stops the brief", () => {
  assert.equal(fill("{{a}} {{a}}", { a: "{{b}}$&" }), "{{b}}$& {{b}}$&");
  for (const values of [{}, { a: undefined }, { a: null }]) assert.throws(() => fill("{{a}}", values), /\{\{a\}\}/);
});
