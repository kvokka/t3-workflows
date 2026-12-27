// A session that only reads: it works in a copy of the commit it is about, its client refuses what could change anything,
// and the copy goes with the session or with the run.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { after, test } from "node:test";
import { keepSettings } from "../support/records.mjs";
import { sandbox } from "../support/repos.mjs";
import { commands, git, records, refused, replay } from "../support/runtime.mjs";

const { dir, repo, cleanup } = sandbox("reading");
after(cleanup);
const { attempt } = await import("../../workflows/src/sessions/brief.mjs");
const { discardCopy, inputFile, workingCopy } = await import("../../workflows/src/engine/scratch.mjs");
const { versions } = await import("../../workflows/src/engine/versions.mjs");
const { withDetached } = await import("../../workflows/src/git/snapshot.mjs");
const { writeRefs } = await import("../../workflows/src/project/refs.mjs");
const { finishWork, settled } = await import("../../workflows/src/runs/runs.mjs");
const { openCopy } = await import("../../workflows/src/sessions/reading.mjs");
const { default: loop } = await import("../../workflows/review-loop.mjs");

const head = (path) => git(path, "rev-parse", "HEAD");
const trees = (path) => git(path, "worktree", "list", "--porcelain").match(/^worktree .+$/gm);
// A repository whose checkout moved on after the commit that is reviewed.
let count = 0;
const project = () => {
  const path = repo(`shop-${++count}`, { files: { "a.txt": "reviewed\n", ".claude/settings.json": "{}" } });
  const commit = head(path);
  writeFileSync(join(path, "a.txt"), "later\n");
  git(path, "commit", "-qam", "test: later");
  return { path, commit };
};
// The session `review` of the run `id`; `look(options)` is what happens while it is at work.
const review = (history, id, { path, commit }, look, more = {}) => {
  T3.agent = history.agent((_, options) => look(options) ?? { outcome: "done", value: "fine", thread: { threadId: "reader" } });
  return history.run(attempt(id, "review", { client: "claude", preset: "coder", project: path, reads: { repo: path, commit }, brief: "Review it.", ...more }));
};

// The copy of the session `review` of the run `id`, before the session starts.
const opened = (id, { path, commit }) => replay().run(openCopy(id, "review", { client: "claude" }, { repo: path, commit }));

test("a review works in a copy of its commit, whatever happens in the checkout, and the copy goes with it", async () => {
  const shop = project();
  let copy;
  const result = await review(replay(), "copy", shop, ({ workspace, brief }) => {
    copy = workspace.worktreePath;
    assert.equal(workspace.type, "existing_worktree");
    assert.deepEqual([head(copy), git(copy, "branch", "--show-current"), readFileSync(join(copy, "a.txt"), "utf8")], [shop.commit, "", "reviewed\n"]);
    assert.ok(brief.startsWith(`[EP: coder]\nYou work in a copy of the commit \`${shop.commit}\``));
    assert.match(brief, /refuses everything else, also to your helpers.*Review it\.$/s);
  });
  assert.equal(result.outcome, "done");
  assert.ok(!existsSync(copy));
  assert.deepEqual(trees(shop.path), [`worktree ${shop.path}`]);
  assert.equal(readFileSync(join(shop.path, "a.txt"), "utf8"), "later\n");
});

test("a review that Engineering Principles would refuse leaves no copy behind", async (t) => {
  t.after(() => { commands.on = null; });
  commands.on = (file) => file === "claude" ? [{ id: "engineering-principles@o", enabled: true, installPath: "/plugin" }]
    : file === "python3" ? refused("Expected a nonempty list of tags in guide.md") : undefined;
  const shop = project();
  const result = await review(replay(), "refused", shop, () => assert.fail("the review started"));
  assert.match(result.reason, /^the agent could not be started: .*Expected a nonempty list of tags in guide\.md$/);
  assert.deepEqual(trees(shop.path), [`worktree ${shop.path}`]);
});

test("in the copy Claude Code runs the hook before every tool, in the mode in which it does nothing without a permission", async () => {
  const shop = project();
  await review(replay(), "claude", shop, ({ workspace: { worktreePath: copy }, runtimeMode }) => {
    assert.equal(runtimeMode, "approval-required");
    const { hooks: { PreToolUse: [{ matcher, hooks: [{ command }] }] } } = JSON.parse(readFileSync(join(copy, ".claude/settings.local.json"), "utf8"));
    assert.equal(matcher, "*");
    const decision = (tool_name, tool_input) => JSON.parse(spawnSync("sh", ["-c", command],
      { cwd: copy, input: JSON.stringify({ cwd: "/elsewhere", tool_name, tool_input }), encoding: "utf8" }).stdout).hookSpecificOutput.permissionDecision;
    assert.equal(decision("Bash", { command: `echo x >> ${shop.path}/a.txt` }), "deny");
    assert.equal(decision("Edit", { file_path: join(shop.path, "a.txt") }), "deny");
    assert.equal(decision("Bash", { command: "git diff HEAD~1..HEAD" }), "allow");
  });
});

test("a review counts as done only once its helpers and its background work have ended, and its copy stays until then", async (t) => {
  t.after(() => { delete commands.threads.reader; });
  const shop = project();
  const history = replay();
  let copy;
  commands.threads.reader = { threadId: "reader", status: "completed", activeRunId: null, pendingBackgroundTasks: [{ taskId: "helper" }] };
  const look = ({ workspace }) => { copy = workspace.worktreePath; };
  await assert.rejects(review(history, "late", shop, look), /Agent stop unconfirmed.*reader/);
  assert.ok(existsSync(copy));
  delete commands.threads.reader.pendingBackgroundTasks;
  assert.equal((await review(history, "late", shop, look)).outcome, "done");
  assert.ok(!existsSync(copy));
});

test("the end of a run forgets the copies of the sessions that gave no result, and an interrupted one is made anew", async () => {
  const shop = project();
  const history = replay();
  const failed = () => ({ outcome: "failed", reason: "cut short", thread: { threadId: "reader" } });
  await review(history, "ended", shop, failed);
  assert.equal(trees(shop.path).length, 2);
  // The server stopped while Git was still filling the folder.
  const [, copy] = trees(shop.path).map((line) => line.slice("worktree ".length));
  writeFileSync(join(copy, "half"), "written");
  await review(replay(), "ended", shop, () => {
    assert.ok(!existsSync(join(copy, "half")));
    return failed();
  });
  await loop.onEnd({}, { id: "ended", outcome: "completed" }).run();
  assert.deepEqual(trees(shop.path), [`worktree ${shop.path}`]);
  assert.ok(!existsSync(copy));
});

test("a cancelled run keeps what a session reads until that session and its helpers have stopped, and a retry then removes it", async (t) => {
  t.after(() => {
    commands.runs = {};
    delete commands.threads.reader;
  });
  const shop = project();
  let step = { name: "review", kind: "agent", threadId: "reader" };
  commands.runs = { cut: () => ({ run: { runId: "cut", workflow: "review-loop", status: "cancelled", version: 1 }, steps: [step] }) };
  const copy = await opened("cut", shop);
  const brief = await inputFile("cut", "Review it.").run();
  const there = () => [copy, brief].map((path) => existsSync(path));
  const end = () => finishWork({ id: "cut", outcome: "cancelled" }).run();
  // First the session itself is at work, then a helper it left behind.
  step = { ...step, status: "running" };
  await assert.rejects(end(), /Agents still running/);
  assert.deepEqual(there(), [true, true]);
  step = { ...step, status: "completed" };
  commands.threads.reader = { threadId: "reader", status: "completed", activeRunId: null, pendingBackgroundTasks: [{ taskId: "helper" }] };
  await assert.rejects(end(), /Agent stop unconfirmed.*reader/);
  assert.deepEqual([...there(), trees(shop.path).length], [true, true, 2]);
  delete commands.threads.reader.pendingBackgroundTasks;
  await end();
  assert.deepEqual([...there(), trees(shop.path).length], [false, false, 1]);
});

test("the next run on the checkout removes what a cancelled one left, whose end had given up while a session was at work", async (t) => {
  t.after(() => {
    commands.runs = {};
    records.clear();
  });
  const shop = project();
  const copy = await opened("given-up", shop);
  const steps = [{ name: "review", kind: "agent", threadId: "reader", status: "running" }, { name: "onEnd", status: "failed", attempts: 4 }];
  commands.runs = { "given-up": () => ({ run: { runId: "given-up", workflow: "review-loop", status: "cancelled", version: 1 }, steps }) };
  await assert.rejects(finishWork({ id: "given-up", outcome: "cancelled" }).run(), /Agents still running/);
  assert.ok(existsSync(copy));
  steps[0].status = "completed";
  keepSettings("given-up");
  await settled("given-up").run();
  assert.deepEqual([existsSync(copy), trees(shop.path).length, records.has("run-settings/given-up")], [false, 1, false]);
});

const files = (id, ...parts) => join(process.env.HOME, ".t3/workflow-files", id, ...parts);
const later = () => finishWork({ id: "later", outcome: "completed" }).run();
const ENDED = { status: "cancelled", endedAt: "then" };

test("the end of a later run removes what a cancelled one left, or one that T3 retired, once its sessions and its loops have ended", async (t) => {
  t.after(() => {
    commands.runs = {};
    records.clear();
    T3.runs = undefined;
  });
  const shop = project();
  const session = { name: "review", kind: "agent", threadId: "reader", status: "running" };
  const end = { name: "onEnd", status: "failed", attempts: 3 };
  const shown = (runId, version, steps) => () => ({ run: { runId, workflow: "epic", version, ...ENDED }, steps });
  commands.runs = { "gave-up": shown("gave-up", versions.epic, [session, end]), retired: shown("retired", 1, [{ ...session, status: "completed" }]),
    unknown: () => refused("no such run") };
  for (const id of ["unknown", "gave-up"]) keepSettings(id, null, 0);
  T3.runs = () => Effect.succeed([]);
  const left = await opened("gave-up", shop);
  // Its session is at work, and then T3 still has an attempt of its end to make.
  await later();
  session.status = "completed";
  await later();
  assert.ok(existsSync(left));
  end.attempts = 4;
  await later();
  assert.deepEqual([existsSync(left), trees(shop.path).length, records.has("run-settings/gave-up")], [false, 1, false]);
  // T3 never ends a run whose version it no longer has, and a loop of that epic still reads its files.
  const old = await opened("retired", shop);
  keepSettings("retired", null, 0);
  records.set("children/review-loop/retired/build", { parent: "retired", workflow: "review-loop", key: "retired/build", id: "loop" });
  const loops = [{ id: "loop", workflow: "review-loop", key: "retired/build", endedAt: null }];
  commands.runs.loop = () => ({ run: { runId: "loop", workflow: "review-loop", status: "completed", version: 1, endedAt: loops[0].endedAt }, steps: [] });
  T3.runs = () => Effect.succeed(loops);
  await later();
  assert.ok(existsSync(old));
  loops[0].endedAt = "then";
  // The list of T3 already says that a run is at work, so nobody looks at it.
  const { retired } = commands.runs;
  let looks = 0;
  commands.runs.retired = () => (looks++, retired());
  loops.push({ id: "retired", workflow: "epic", key: "k", endedAt: null });
  await later();
  loops.pop();
  commands.runs.retired = retired;
  assert.equal(looks, 0);
  // A run that began just now is at work or about to end, so nobody asks for it.
  keepSettings("retired");
  await later();
  assert.ok(existsSync(old));
  keepSettings("retired", null, 0);
  await later();
  assert.deepEqual([existsSync(old), trees(shop.path).length], [false, 1]);
});

test("the files of a run that T3 retired stay while a loop it started, or a helper there, can read them, whoever cleans up", async (t) => {
  t.after(() => {
    commands.runs = {};
    delete commands.threads.writer;
    records.clear();
    T3.runs = undefined;
  });
  const { path, commit } = project();
  const at = { path, base: commit };
  for (const [i, clean] of [later, () => settled("epic1").run()].entries()) {
    const id = `epic${i}`;
    keepSettings(id, null, 0);
    const file = (await writeRefs(id, { platform: at, api: at }, { api: "main" }).run()).platform;
    const key = `${id}/build`;
    records.set(`children/review-loop/${key}`, { parent: id, workflow: "review-loop", key, id: "loop" });
    records.set("cancellation/loop", "draining");
    // The loop was cancelled between the result of its coder and the look at the helpers of that one, and its end gave up.
    commands.runs = {
      [id]: { run: { runId: id, workflow: "epic", version: 1, ...ENDED }, steps: [] },
      loop: { run: { runId: "loop", workflow: "review-loop", version: versions["review-loop"], ...ENDED },
        steps: [{ name: "coder-1", kind: "agent", threadId: "writer", status: "completed" }, { name: "onEnd", status: "failed", attempts: 4 }] },
    };
    T3.runs = () => Effect.succeed([{ id: "loop", workflow: "review-loop", key, ...ENDED }]);
    commands.threads.writer = { threadId: "writer", status: "completed", activeRunId: null, pendingBackgroundTasks: [{ taskId: "helper" }] };
    if (clean === later) await clean();
    else await assert.rejects(clean(), /Agent stop unconfirmed.*writer/);
    assert.ok(existsSync(file), id);
    delete commands.threads.writer.pendingBackgroundTasks;
    await clean();
    assert.deepEqual([existsSync(file), existsSync(files(id, "scratch"))], [false, false], id);
    assert.deepEqual([...records.keys()].filter((key) => key.includes(id) && !key.startsWith("cancellation/")), []);
  }
});

test("the end of a run leaves the files of a workflow of others whose clean-up gave up, and takes those of an epic", async (t) => {
  t.after(() => {
    commands.runs = {};
    records.clear();
    T3.runs = undefined;
    rmSync(files("independent"), { recursive: true });
  });
  T3.runs = () => Effect.succeed([]);
  const gaveUp = (runId, workflow) => ({ run: { runId, workflow, status: "completed", endedAt: "then", version: 1 }, steps: [{ name: "onEnd", status: "failed", attempts: 4 }] });
  commands.runs = { independent: gaveUp("independent", "export"), tried: gaveUp("tried", "epic") };
  mkdirSync(files("independent", "scratch"), { recursive: true });
  writeFileSync(files("independent", "scratch/orders.csv"), "1,tea");
  utimesSync(files("independent", "scratch"), 0, 0);
  keepSettings("tried", null, 0);
  // A run of another version left its settings in another form.
  records.set("run-settings/previous", { language: "English" });
  const brief = await inputFile("tried", "Review it.").run();
  await later();
  assert.deepEqual([existsSync(brief), readFileSync(files("independent", "scratch/orders.csv"), "utf8")], [false, "1,tea"]);
});

test("a claim leaves the settings of a cancelled run to the attempts its end still has", async (t) => {
  t.after(() => {
    commands.runs = {};
    records.clear();
  });
  const end = { name: "onEnd", status: "failed", attempts: 1 };
  commands.runs = { retried: { run: { runId: "retried", workflow: "epic", status: "cancelled", version: 1 }, steps: [end] } };
  records.set("cancellation/retried", "idle");
  keepSettings("retried", "/keys/ours");
  await settled("retried").run();
  assert.ok(records.has("run-settings/retried"));
  end.attempts = 4;
  await settled("retried").run();
  assert.ok(!records.has("run-settings/retried"));
});

test("the end of a run leaves what others put among its files, under any name, and removes its own", async (t) => {
  const shop = project();
  const copy = await opened("shared", shop);
  const brief = await inputFile("shared", "Review it.").run();
  git(shop.path, "worktree", "unlock", copy);
  git(shop.path, "worktree", "remove", "--force", copy);
  const theirs = [copy, `${copy}~gone`, files("shared", "scratch/brief-of-mine")];
  for (const [i, path] of theirs.entries()) {
    git(shop.path, "worktree", "add", "-qb", `owner${i}`, path);
    writeFileSync(join(path, "notes"), "editing");
  }
  const said = t.mock.method(console, "warn", () => {});
  await finishWork({ id: "shared", outcome: "completed" }).run();
  assert.deepEqual([theirs.map((path) => readFileSync(join(path, "notes"), "utf8")), existsSync(brief), trees(shop.path).length], [["editing", "editing", "editing"], false, 4]);
  assert.match(said.mock.calls[0].arguments[0], /^The end of a workflow run left what it cannot prove to be its own$/);
  assert.equal(said.mock.calls[0].arguments[1].run, "shared");
  for (const path of theirs) assert.ok(said.mock.calls[0].arguments[1].paths.includes(path));
  assert.deepEqual([...records.keys()].filter((key) => key.startsWith("scratch/shared/")), []);
  // The same where somebody moved what the run made away and put something of theirs in its place.
  const file = await inputFile("shared", "Review it.").run();
  const folders = [await workingCopy("shared", "evidence").run(), await workingCopy("shared", "evidence").run()];
  await discardCopy("shared", folders[1]).run();
  assert.ok(!existsSync(folders[1]));
  assert.equal([...records.keys()].filter((key) => key.startsWith("scratch/shared/evidence-")).length, 1);
  const text = await inputFile("shared", "Review it.").run();
  for (const path of [file, folders[0], text]) renameSync(path, `${path}-moved`);
  writeFileSync(text, "editing");
  for (const [i, path] of [file, ...folders].entries()) {
    git(shop.path, "worktree", "add", "-qb", `replaced${i}`, path);
    writeFileSync(join(path, "notes"), "editing");
    theirs.push(path);
  }
  await finishWork({ id: "shared", outcome: "completed" }).run();
  assert.deepEqual([theirs.filter((path) => !existsSync(join(path, "notes"))), readFileSync(text, "utf8")], [[], "editing"]);
  // And where the run has nothing of its own left there.
  await finishWork({ id: "shared", outcome: "completed" }).run();
  assert.deepEqual(theirs.filter((path) => !existsSync(join(path, "notes"))), []);
});

test("an empty or an equal file or folder at the place of one that the run made stays, and is named", async (t) => {
  const said = t.mock.method(console, "warn", () => {});
  const id = "equal";
  const text = "report";
  const [equal, empty, edited, own] = await Promise.all([1, 2, 3, 4].map(() => inputFile(id, text).run()));
  const [folder, kept] = await Promise.all([1, 2].map(() => workingCopy(id, "evidence").run()));
  for (const [path, now] of [[equal, text], [empty, ""]]) {
    renameSync(path, files(id, `moved-${now.length}`));
    writeFileSync(path, now);
  }
  chmodSync(edited, 0o600);
  writeFileSync(edited, "report of mine");
  renameSync(folder, files(id, "moved"));
  mkdirSync(folder);
  // What a stop leaves of a creation: a record alone, one with an empty file, and one with a half of the text. Nobody can
  // tell the half from what a person made of the text.
  const cut = async (change) => {
    const path = await inputFile(id, text).run();
    const key = `scratch/${id}/${basename(path)}`;
    const { file } = records.get(key);
    records.set(key, { file: change(path, file) });
    return path;
  };
  const absent = await cut((path) => (rmSync(path), {}));
  const unknown = await cut((path) => { chmodSync(path, 0o600); writeFileSync(path, ""); return {}; });
  const half = await cut((path, file) => { chmodSync(path, 0o600); writeFileSync(path, "rep"); return file; });
  const replaced = await cut((path, file) => { rmSync(path); writeFileSync(path, ""); return file; });
  await finishWork({ id, outcome: "completed" }).run();
  assert.deepEqual([own, kept, absent].filter(existsSync), []);
  const left = [equal, empty, edited, folder, unknown, half, replaced];
  assert.deepEqual(left.filter((path) => !existsSync(path)), []);
  assert.deepEqual([equal, empty, edited].map((path) => readFileSync(path, "utf8")), [text, "", "report of mine"]);
  const line = said.mock.calls[0].arguments[1].paths.join(", ");
  for (const path of left) assert.ok(line.includes(path), path);
  assert.deepEqual([...records.keys()].filter((key) => key.startsWith(`scratch/${id}/`)), []);
});

test("the text of a person stays in a file whose creation was cut short at any moment, and is named", async (t) => {
  const said = t.mock.method(console, "warn", () => {});
  const { set } = records;
  t.after(() => { records.set = set; });
  // The store fails at each write in turn, up to one after the last.
  for (const at of [1, 2, 3]) {
    const id = `cut-${at}`;
    let writes = 0;
    records.set = (key, value) => {
      if (key.startsWith(`scratch/${id}/`) && ++writes === at) throw new Error("store unavailable");
      return set.call(records, key, value);
    };
    await inputFile(id, "original").run().catch(({ message }) => assert.equal(message, "store unavailable"));
    records.set = set;
    const [name] = existsSync(files(id, "scratch")) ? readdirSync(files(id, "scratch")) : [];
    assert.equal(!name, at === 1);
    if (!name) continue;
    const path = files(id, "scratch", name);
    chmodSync(path, 0o600);
    writeFileSync(path, "personal");
    said.mock.resetCalls();
    await finishWork({ id, outcome: "completed" }).run();
    assert.equal(readFileSync(path, "utf8"), "personal", id);
    assert.ok(said.mock.calls[0].arguments[1].paths.includes(path), id);
  }
  // Somebody writes while the last record is on its way.
  records.set = (key, value) => {
    if (value.file?.digest) {
      const path = files("written", "scratch", basename(key));
      chmodSync(path, 0o600);
      writeFileSync(path, "personal");
    }
    return set.call(records, key, value);
  };
  const path = await inputFile("written", "original").run();
  records.set = set;
  await finishWork({ id: "written", outcome: "completed" }).run();
  assert.equal(readFileSync(path, "utf8"), "personal");
});

test("the end of a run of an earlier version removes its copy and leaves the files whose records it cannot read", async (t) => {
  const said = t.mock.method(console, "warn", () => {});
  const shop = project();
  const copy = await opened("earlier", shop);
  // The seal had the mark alone, and the records had the digest of a file and a word that lay in a folder.
  const [name] = readdirSync(join(shop.path, ".git/worktrees"));
  writeFileSync(join(shop.path, ".git/worktrees", name, "t3-workflow"), records.get("scratch/earlier/reading/review").copy.mark);
  const brief = await inputFile("earlier", "report").run();
  const folder = await workingCopy("earlier", "evidence").run();
  records.set(`scratch/earlier/${basename(brief)}`, { file: "digest" });
  records.set(`scratch/earlier/${basename(folder)}`, { folder: "word" });
  await finishWork({ id: "earlier", outcome: "completed" }).run();
  assert.deepEqual([existsSync(copy), trees(shop.path).length, existsSync(brief), existsSync(folder)], [false, 1, true, true]);
  for (const path of [brief, folder]) assert.ok(said.mock.calls[0].arguments[1].paths.includes(path));
  assert.deepEqual([...records.keys()].filter((key) => key.startsWith("scratch/earlier/")), []);
});

test("a file that somebody put where the run keeps its copies stays, and the run ends all the same", async (t) => {
  t.mock.method(console, "warn", () => {});
  const brief = await inputFile("filed", "Review it.").run();
  writeFileSync(files("filed", "scratch/reading"), "mine");
  await finishWork({ id: "filed", outcome: "completed" }).run();
  assert.deepEqual([existsSync(brief), readFileSync(files("filed", "scratch/reading"), "utf8")], [false, "mine"]);
});

test("the copy goes also where Git links worktrees by relative paths", async () => {
  const shop = project();
  git(shop.path, "config", "worktree.useRelativePaths", "true");
  let copy;
  await review(replay(), "relative", shop, ({ workspace }) => {
    copy = workspace.worktreePath;
    assert.match(readFileSync(join(copy, ".git"), "utf8"), /^gitdir: \.\./);
  });
  assert.ok(!existsSync(copy));
  assert.deepEqual(trees(shop.path), [`worktree ${shop.path}`]);
});

test("a project whose settings folder is a link gets no file through it", async () => {
  const shop = project();
  const outside = join(dir, "outside");
  mkdirSync(outside);
  git(shop.path, "rm", "-rq", ".claude");
  symlinkSync(outside, join(shop.path, ".claude"));
  git(shop.path, "add", ".claude");
  git(shop.path, "commit", "-qm", "test: link");
  await assert.rejects(review(replay(), "linked", { path: shop.path, commit: head(shop.path) }, () => assert.fail("a session started")), /without symlinks: \.claude/);
  assert.ok(!existsSync(join(outside, "settings.local.json")));
});

test("a look at a commit leaves no worktree behind and runs no hook of the project, also when it fails", async () => {
  const shop = project();
  const hooks = join(shop.path, ".git/hooks");
  writeFileSync(join(hooks, "post-checkout"), `#!/bin/sh\ntouch ${dir}/hook-ran\n`, { mode: 0o755 });
  git(shop.path, "config", "core.hooksPath", hooks);
  assert.equal(await withDetached(shop.path, shop.commit, (path) => readFileSync(join(path, "a.txt"), "utf8")), "reviewed\n");
  await assert.rejects(withDetached(shop.path, shop.commit, () => { throw new Error("refused"); }), /refused/);
  assert.deepEqual(trees(shop.path), [`worktree ${shop.path}`]);
  assert.ok(!existsSync(join(dir, "hook-ran")));
});
