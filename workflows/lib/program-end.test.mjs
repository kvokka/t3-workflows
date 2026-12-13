// The accepted commit is on origin before the final report. Move the local
// branch at that boundary, then finish by budget or by the owner's stop.
import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mock } from "node:test";
import { fakeAge, git, records, replay } from "./test-runtime.mjs";

const tmp = process.env.HOME = process.env.TMPDIR = mkdtempSync(join(tmpdir(), "program-end-"));
process.on("exit", () => rmSync(tmp, { recursive: true, force: true }));
const root = join(tmp, "o", "shop");
const origin = root + ".git";
const url = "https://github.com/o/shop";
const issue = url + "/issues/1";
const branch = "program/abcd1234";
const { execFile } = childProcess;
let accepted, worktree, pullLists, edits, pushes, runs;
const reports = [];
mock.method(childProcess, "execFile", (file, args, options, done) => {
  if (file === "git") {
    if (args[0] === "push") pushes++;
    return execFile(file, args, options, done);
  }
  if (file === "age" || file === "ssh-keygen") return fakeAge(file, args, done);
  const send = (data) => done(null, typeof data === "string" ? data : JSON.stringify(data), "");
  if (file === "node") return send("Usage");
  assert.equal(file, "gh");
  switch (args.slice(0, 2).join(" ")) {
    case "api graphql":
      return send({ data: { resource: {
        title: "Export", body: "", viewerDidAuthor: false, url: issue,
        repository: { planningStatuses: { nodes: [{ id: "1", name: "In progress" }] } },
        comments: { nodes: [], pageInfo: { hasNextPage: false } }, subIssues: { nodes: [] },
      } } });
    case "issue list": return send([]);
    case "issue view": return send({ parent: { url: issue }, subIssues: { nodes: [] } });
    case "issue create": return send(url + "/issues/2");
    case "issue close":
      assert.equal(git(origin, "rev-parse", branch), accepted);
      git(worktree, "commit", "--allow-empty", "-qm", "unreviewed");
      return send("");
    case "issue comment": reports.push(args.at(-1)); return send(issue);
    case "issue edit": return send("");
    case "repo view": return send({ id: "shop", url, defaultBranchRef: { name: "main" } });
    case "pr list":
      pullLists++;
      return send([{ url: url + "/pull/3", headRefOid: accepted, headRefName: branch, baseRefName: "main",
        state: "OPEN", isDraft: true, headRepository: { id: "shop" } }]);
    case "pr edit": edits++; return send("");
    default: throw Error(args.join(" "));
  }
});
syncBuiltinESMExports();
Object.assign(T3, {
  stop: (reason) => Effect.fail(new Error(reason)),
  runs: () => Effect.succeed(runs),
  start: ({ name }, input, { key }) => Effect.sync(() => {
    assert.equal(name, "review-loop");
    worktree = input.worktree;
    git(worktree, "commit", "--allow-empty", "-qm", "reviewed");
    accepted = git(worktree, "rev-parse", "HEAD");
    records.set("run-results/build", { disposition: "passed", outcome: "reviewed", worktree, score: 10, head: accepted,
      branch: git(worktree, "branch", "--show-current"), summary: "" });
    runs.push({ id: "build", title: "Built", workflow: name, status: "completed", key, endedAt: "now" });
    return { runId: "build" };
  }),
});
const { default: program } = await import("../program.mjs");
for (const milestones of [1, 2]) {
  records.clear();
  runs = [];
  reports.length = pullLists = edits = pushes = 0;
  git(tmp, "init", "--bare", "-qb", "main", origin);
  git(tmp, "clone", "-q", origin, root);
  git(root, "config", "user.name", "t");
  git(root, "config", "user.email", "t@example.org");
  writeFileSync(join(root, "t3.json"), '{"scripts":[{"name":"ci","command":"true"}]}');
  git(root, "add", ".");
  git(root, "commit", "-qm", "start");
  const history = replay();
  T3.agent = history.agent(() => ({ outcome: "done", thread: "plan", value: {
    done: false, title: "Export", task: "Export", note: "",
  } }));
  if (milestones > 1) records.set("program-stops/abcd1234", { url: issue, hard: false });
  const input = { root, issue, goal: "Export", milestones, epic: { planReviewers: [] } };
  await assert.rejects(history.run(program.body(input, { id: "abcd1234" })), milestones === 1 ? /limit of milestones/ : /owner stopped/);
  assert.notEqual(git(root, "rev-parse", branch), accepted);
  assert.equal(git(origin, "rev-parse", branch), accepted);
  assert.deepEqual([pushes, pullLists, edits], [1, 1, 1]);
  assert.ok(reports.at(-1).includes(url + "/pull/3"));
  for (const path of [root, origin, worktree]) rmSync(path, { recursive: true });
}
