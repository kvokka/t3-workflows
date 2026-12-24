// The address of a run in T3, and what a public text says of a failure.
import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { sandbox } from "../support/repos.mjs";
import "../support/runtime.mjs";

const { dir: home, cleanup } = sandbox("links");
after(cleanup);
const { cancellation, forgetAddress, openAt, publicStep, runLink } = await import("../../workflows/src/engine/links.mjs");
const runtime = join(home, ".t3", "userdata", "server-runtime.json");

test("a run is linked at the owner's own address, else where the server listens, else at T3's default", () => {
  assert.equal(runLink("run", "Open"), "[Open](http://127.0.0.1:3773/workflows?run=run)");
  mkdirSync(join(runtime, ".."), { recursive: true });
  try {
    writeFileSync(runtime, JSON.stringify({ origin: "http://127.0.0.1:4000" }));
    openAt("run", null);
    assert.equal(runLink("run", "Open"), "[Open](http://127.0.0.1:4000/workflows?run=run)");
    openAt("run", "https://t3.example.org/");
    assert.equal(runLink("run", "Open"), "[Open](https://t3.example.org/workflows?run=run)");
    assert.match(runLink("other/run", "Open"), /127\.0\.0\.1:4000\/workflows\?run=other%2Frun/);
    forgetAddress("run");
    assert.match(runLink("run", "Open"), /127\.0\.0\.1:4000/);
  } finally {
    rmSync(runtime);
  }
});

test("a public text names the class of a failure and the run, and only the notice in T3 gives the reason", () => {
  assert.match(publicStep("run", "coder-1", "Session interrupted"), /^Session interrupted\. Inspect \[coder-1\]\(http.*run=run\) in T3\.$/);
  const end = { id: "run", reason: "PRIVATE" };
  assert.match(cancellation(end), /^Cancellation recorded\. Inspect \[onEnd\]/);
  assert.doesNotMatch(cancellation(end), /PRIVATE/);
  assert.equal(cancellation(end, true), "PRIVATE");
  assert.equal(cancellation({ id: "run" }, true), "No reason was given.");
});
