// Real loop, Git gate and files. No writer or independent reviewer may substitute a different pair.
import assert from "node:assert/strict";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { commands, fakeAgent, git, records, validate } from "../support/runtime.mjs";
import { GATE, sandbox } from "../support/repos.mjs";

const { dir: tmp, repo, cleanup } = sandbox("comparison");
after(cleanup);
process.env.TMPDIR = tmp;
const project = repo("export", { branch: "milestone/abc-m1", files: { "t3.json": GATE } });
commands.on = (_file, args) => assert.notEqual(args[0], "push");
T3.subject = () => Effect.void;
T3.stop = (reason) => Effect.fail(new Error(reason));
const loop = (await import("../../workflows/review-loop.mjs")).default;
const { folderFor, inspectPair } = await import("../../workflows/src/evidence/comparison.mjs");
const { builtOf } = await import("../../workflows/src/program/keys.mjs");
const base = git(project, "rev-parse", "HEAD");
git(project, "commit", "-qm", "test: export CSV", "--allow-empty");
const head = git(project, "rev-parse", "HEAD");
const pair = { base, head, format: "txt", description: "Export adds headers" };

// The scenarios share one project and follow each other; the last one moves the head of the pair.
const shows = {
  approved: "an approved pair is named to the owner without the coder's report and reaches the program's build",
  private: "a pair the reviewer does not approve ends the run without a comparison",
  tampered: "a file that changes after the coder submitted the pair ends the run without a comparison",
  wrong: "a pair at a head that was not tested is refused twice, before any review",
  missing: "a pair with a missing file is refused twice, and the outcome names no temporary path",
  fixed: "the loop's own fix commit follows the head the coder captured, and the pair keeps that head",
};
for (const [id, name] of Object.entries(shows)) {
  test(name, async () => {
    if (id === "fixed") {
      // The loop's own fix commit follows the commit the coder captured.
      const scripts = [{ name: "ci", command: "true" }, { name: "ci-fix", command: "echo fixed >style && git add style" }];
      writeFileSync(join(project, "t3.json"), JSON.stringify({ scripts }));
      writeFileSync(join(project, "style"), "");
      git(project, "add", ".");
      git(project, "commit", "-qm", "test: lint the export");
      pair.head = git(project, "rev-parse", "HEAD");
    }
    const folder = folderFor(id, 1);
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "before.txt"), "1");
    if (id !== "missing") writeFileSync(join(folder, "after.txt"), "id\n1");
    T3.agent = fakeAgent((name, { brief, returns }) => {
      if (name.startsWith("coder-")) {
        assert.ok(brief.includes(folderFor(id, Number(name.slice(6)))));
        if (name === "coder-2") assert.match(brief, id === "missing" ? /ENOENT.*after.txt/ : /tested revisions/);
        assert.doesNotMatch(brief, /publishComparison/);
        const value = { status: "done", observations: [], report: "PRIVATE", comparison: pair };
        assert.match(validate(returns, { ...value, comparison: { ...pair, description: "/home/private" } }), /spaces and , \. : ! \? …/);
        if (id === "wrong") value.comparison = { ...pair, head: "a".repeat(40) };
        return { outcome: "done", value };
      }
      if (name === "reviewer-1") {
        assert.ok(!["wrong", "missing"].includes(id));
        for (const text of [pair.description, base, pair.head, folder + "/before.txt", folder + "/after.txt", "publishComparison"])
          assert.ok(brief.includes(text), text);
        assert.doesNotMatch(brief, /before-after:before-after/);
        if (id === "tampered") writeFileSync(join(folder, "after.txt"), "id\n2");
        return { outcome: "done", value: { findings: [], observations: [], score: 10, review: "", publishComparison: id !== "private" } };
      }
      assert.equal(name, "summary");
      assert.ok(!brief.includes(folder));
      return { outcome: "done", value: "Export" };
    });
    const run = loop.body({ project, worktree: project, thread: "owner", base, task: "Export", reviews: 1, ciCycles: 1 }, { id }).run();
    if (id === "fixed") {
      const passed = await run;
      assert.equal(passed.comparison.head, pair.head);
      assert.equal(git(project, "rev-parse", "HEAD~1"), pair.head);
    } else if (id === "approved") {
      const passed = await run;
      const notice = records.get("notifications/owner/approved/notify");
      assert.ok(notice.includes(folder + "/before.txt") && notice.includes(folder + "/after.txt"));
      assert.doesNotMatch(notice, /PRIVATE/);
      const build = await builtOf({ id, workflow: "review-loop", key: "abc/m1", status: "completed" }, project).run();
      assert.deepEqual(build.repos[0].comparison, passed.comparison);
    } else {
      await assert.rejects(run, { private: /did not approve/, tampered: /changed after submission/ }[id] ?? /Invalid evidence twice/);
      const result = records.get("run-results/" + id);
      assert.equal(result?.comparison, undefined);
      if (id === "missing") assert.ok(!result.outcome.includes(tmp));
    }
    await loop.onEnd({ project }, { id, outcome: "completed" }).run();
  });
}

test("a link in the folder of the approved pair above is no comparison file", async () => {
  const folder = folderFor("approved", 1);
  symlinkSync("before.txt", join(folder, "before.png"));
  await assert.rejects(inspectPair(folder, { ...pair, format: "png" }, base, pair.head).run(), /regular comparison file/);
});
