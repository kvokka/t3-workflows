// Exercise the full result with all program checkouts, including a neighbour outside the plan.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { git, records, replay } from "./test-runtime.mjs";

const tmp = mkdtempSync(join(tmpdir(), "epic-result-"));
process.env.HOME = process.env.TMPDIR = tmp;
process.env.PATH = tmp + ":" + process.env.PATH;
writeFileSync(join(tmp, "mise"), "#!/bin/sh\necho '{}'\n", { mode: 0o755 });
const root = join(tmp, "o/root"), api = join(tmp, "o/api"), web = join(tmp, "o/web");
const worktrees = { root, api, web };
const repos = { root: { path: "." }, api: { path: "../api" }, web: { path: "../web" } };
const head = (path) => git(path, "rev-parse", "HEAD");
const commit = (path, file, content) => {
  writeFileSync(join(path, file), content);
  git(path, "add", file);
  git(path, "commit", "-qm", "test: change " + file);
  return head(path);
};
T3.stop = (reason) => Effect.fail(new Error(reason));
T3.ask = () => Effect.succeed({ value: { choice: "more", reason: "keep my work" } });
const { default: epic } = await import("../epic.mjs");
const { fromText } = await import("./step.mjs");

try {
  for (const cwd of Object.values(worktrees)) {
    mkdirSync(cwd, { recursive: true });
    git(cwd, "init", "-qb", "main");
    const ci = cwd === root ? 'if grep -qx docs-red outline; then exit 42; fi' : 'test "$(git -C "$EPIC_ROOT" rev-parse HEAD)" = "$EPIC_ROOT_SHA" && sh "$EPIC_ROOT/check"';
    commit(cwd, "t3.json", JSON.stringify({ scripts: [{ name: "ci", command: ci }, { name: "ci-fix", command: "exit 23" }] }));
  }
  commit(root, "epic.json", JSON.stringify({ repos }));
  mkdirSync(join(root, "engineering/system"), { recursive: true });
  const rules = "engineering/system/rules.md";
  commit(root, rules, "accepted text");
  commit(root, "check", "exit 0");
  const base = head(web);
  for (const id of ["moved", "dirty", "switched", "late", "ok", "same", "docs-red", "red", "green", "overview", "recover"]) {
    const rootTask = ["red", "green", "overview", "recover"].includes(id);
    const jobs = rootTask ? ["root", "api"] : ["api"];
    const journal = replay();
    const runs = [];
    let accepted, summary;
    T3.agent = journal.agent((name, { brief }) => {
      if (name.startsWith("scout-")) return { outcome: "done", value: { involved: true, digest: name } };
      if (name === "plan-1") {
        accepted = id === "same" ? head(root) : commit(root, "outline", id);
        return { outcome: "done", value: {
          title: "Build", root: "plan", criteria: ["built"], seams: [], replies: [],
          repos: jobs.map((repo) => ({ repo, task: "build", done: "works", rules: [] })),
        } };
      }
      assert.equal(name, "summary");
      summary = brief;
      if (id === "late") writeFileSync(join(web, "edit"), "late");
      return { outcome: "done", value: { done: "built", owner: [], details: "" } };
    });
    T3.runs = ({ keyPrefix }) => Effect.sync(() => runs.filter((r) => r.key.startsWith(keyPrefix)));
    T3.start = ({ name }, input, { key }) => Effect.sync(() => {
      const { repo, rootHead } = input.epic;
      const runId = key.replaceAll("/", "-");
      const retry = key.includes("/build-more-");
      const stopped = id === "recover" && repo === "root" && !retry;
      assert.equal(rootHead, accepted);
      assert.match(input.epic.rules, /accepted text/);
      if (repo === "root") {
        if (stopped) writeFileSync(join(root, rules), "unfinished");
        else if (retry) {
          assert.deepEqual(input.followUps, [{ source: "owner", text: "keep my work" }]);
          assert.equal(readFileSync(join(root, rules), "utf8"), "unfinished");
          commit(root, rules, "finished");
        } else if (id === "overview") commit(root, "engineering/system/overview.md", "Reference");
        else commit(root, "check", id === "red" ? "exit 9" : "exit 0\n# new check");
      } else {
        commit(api, "feature", id);
        if (id === "moved") commit(web, "extra", "unreviewed");
        if (id === "dirty") writeFileSync(join(web, "edit"), "unfinished");
        if (id === "switched") git(web, "switch", "-qc", "other");
      }
      runs.push({ id: runId, workflow: name, key, title: "build", status: stopped ? "stopped" : "completed", endedAt: "now" });
      records.set("run-results/" + runId, {
        disposition: stopped ? "stopped" : "passed", outcome: "checked", head: head(input.worktree),
        branch: "epic/" + id, worktree: input.worktree, score: 9, summary: stopped ? "outdated summary" : "latest " + repo,
        ...(repo === "api" && { rootHead }),
      });
      return { runId };
    });
    const run = () => journal.run(epic.body({ root, worktrees, task: "Build", planReviewers: [], base: "main" }, { id }));
    if (["moved", "dirty", "switched", "late"].includes(id)) {
      await assert.rejects(run(), /Expected a clean .*web/);
      assert.ok(!records.has("run-results/" + id));
      if (id === "dirty" || id === "late") rmSync(join(web, "edit"));
      if (id === "late") await run();
    } else await run();
    const result = records.get("run-results/" + id);
    assert.equal(Boolean(result), !["moved", "dirty", "switched"].includes(id));
    if (result) {
      assert.equal(result.disposition, ["red", "docs-red", "recover"].includes(id) ? "failed" : "passed");
      assert.equal(journal.journal.has("final-ci-root"), !rootTask && id !== "same");
      if (id === "docs-red") {
        assert.match(result.outcome, /root .*failed CI .*exit 42/);
        assert.equal(fromText(journal.journal.get("final-ci-root")).head, accepted);
      }
      assert.deepEqual(Object.fromEntries(result.repos.map((r) => [r.repo, r.head])), {
        root: rootTask ? head(root) : accepted, api: head(api), web: base,
      });
      assert.equal(result.repos.find((r) => r.repo === "api").rootHead, id === "red" ? accepted : head(root));
      assert.equal(journal.journal.has("final-ci-api"), rootTask);
      if (rootTask) assert.equal(fromText(journal.journal.get("final-ci-api")).code, id === "red" ? 9 : 0);
      if (id === "recover") {
        assert.match(result.outcome, /Shared rules changed/);
        assert.doesNotMatch(summary, /outdated summary/);
        assert.match(summary, /latest root/);
        const readme = readFileSync(new URL("../epic/README.md", import.meta.url), "utf8");
        const filter = /jq -r '(\[\.steps\[\].*?)'/.exec(readme)[1];
        const steps = [...journal.journal].map(([name, result]) => ({ name, result }));
        const latest = execFileSync("jq", ["-r", filter], { input: JSON.stringify({ steps }), encoding: "utf8" });
        assert.match(latest, /loop\/build-more-1\/root\/start recover-build-more-1-root/);
        assert.doesNotMatch(latest, /recover-build-root/);
        assert.match(latest, /loop\/build\/api\/start recover-build-api/);
      }
    }
    await epic.onEnd({}, { id, outcome: "completed" }).run();
  }
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
