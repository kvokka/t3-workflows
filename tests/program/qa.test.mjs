// QA of a milestone: its result, the evidence it leaves and the way of that evidence to GitHub. That way goes through
// `git commit` with the hooks of the machine and `git push`, also when a capture, a push or a comment fails.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { commands, git, records, refused, validate } from "../support/runtime.mjs";
import { scenarios, stand, states, URL } from "../support/stand.mjs";

const { fromText } = await import("../../src/engine/step.mjs");
const { commitEvidence } = await import("../../src/evidence/publish.mjs");
const { evidence, qaResult } = await import("../../src/program/qa.mjs");

const BRANCH = "qa/p/m1-1";
// A milestone whose plan has one check, on a stand that writes each start and stop to a file and lacks a prerequisite
// once the file `blocked` is there, and what is published of it.
const looked = (t) => {
  const s = stand(t);
  const [events, blocked] = ["events", "blocked"].map((name) => join(s.dir, name));
  const at = s.milestone(1, { qa: scenarios }, { "stand:up": `test ! -e '${blocked}' || exit 75; echo up >> '${events}'`, "stand:down": `echo down >> '${events}'` });
  const origin = `${s.root}.git`;
  return {
    s, at, origin, blocked,
    events: () => readFileSync(events, "utf8").trim().split("\n"),
    folder: (name) => /file under `([^`]+)`/.exec(s.briefs[name])[1],
    sent: () => git(origin, "branch", "--list", BRANCH) !== "",
    report: () => s.hub.issues.get(at.c.ticket).comments.at(-1).body,
  };
};
// The evidence is one commit with that file alone, and the report on the milestone's issue links to it.
const assertPublished = ({ s, origin, report }, file = "export.txt") => {
  const head = git(origin, "rev-parse", BRANCH);
  assert.equal(git(origin, "log", "--format=%s", BRANCH), `test(qa): attach evidence for ${BRANCH}`);
  assert.equal(git(origin, "ls-tree", "-r", "--name-only", BRANCH), file);
  assert.equal(git(origin, "cat-file", "-s", `${BRANCH}:${file}`), "4");
  assert.ok(report().includes(`[${file}](${URL}/blob/${head}/${file})`));
  assert.ok(report().includes(`[QA evidence](${URL}/tree/${head})`));
  assert.ok(!report().includes(s.dir));
};
const unreachable = (s) => s.git("remote", "set-url", "origin", join(s.dir, "o", "missing.git"));
const reachable = (s) => s.git("remote", "set-url", "origin", `${s.root}.git`);

test("a pending QA command pauses publication until the session closes its shell", async (t) => {
  const qa = looked(t);
  const { s, at, events, sent } = qa;
  let statuses = 0;
  commands.on = (file, args, { cwd }) => { if (file === "git" && cwd === s.root && args.includes("status")) statuses++; };
  commands.threads["qa-1-1"] = {
    threadId: "qa-1-1", status: "completed", activeRunId: null,
    pendingBackgroundTasks: [{ kind: "command", taskId: "shell", description: "private arguments" }],
  };
  await assert.rejects(s.check(at), (error) => {
    assert.match(error.message, /Agent stop unconfirmed.*qa-1-1.*pendingBackgroundTasks.*shell/);
    assert.doesNotMatch(error.message, /private arguments/);
    return true;
  });
  assert.match(s.briefs["qa-1-1"], /exit.*interactive shell.*before.*submit.*stand running/is);
  assert.match(s.briefs["qa-1-1"], /requires the workflow to stop the stand.*`blocked`.*evidence.*observed failure/s);
  assert.match(s.briefs["qa-1-1"], /^\[EP: utility\]\n/);
  assert.ok(s.journal.has("qa-1-1"));
  for (const step of ["qa-end-1-1", "shots-1-1"]) assert.ok(!s.journal.has(step));
  assert.ok(!sent());
  delete commands.threads["qa-1-1"];
  s.restart();
  assert.equal((await s.check(at)).failed, false);
  assertPublished(qa);
  assert.deepEqual(events(), ["up"]);
  // The checkout is checked on both sides of the read of its scripts, at the start of the stand, on both sides of QA, and right around its session.
  assert.equal(statuses, 8);
});

test("an evidence file that is missing is captured again by a new session in a new folder", async (t) => {
  const qa = looked(t);
  const { s, at, folder, report } = qa;
  s.qa = (at, name) => {
    writeFileSync(join(at, "other.txt"), "unrelated\n");
    if (name === "qa-1-1") rmSync(join(at, "export.txt"));
    return states("pass");
  };
  assert.equal((await s.check(at)).failed, false);
  assertPublished(qa);
  assert.match(s.journal.get("shots-1-1").reason, /ENOENT.*export\.txt/);
  assert.match(s.briefs["qa-1-1-recapture"], /ENOENT.*export\.txt/);
  for (const name of ["qa-1-1", "qa-1-1-recapture"]) {
    assert.match(s.briefs[name], /shell prompts.*trailing spaces.*final newline.*wc -c/s);
  }
  assert.doesNotMatch(report(), /ENOENT/);
  const [first, second] = [folder("qa-1-1"), folder("qa-1-1-recapture")];
  assert.notEqual(first, second);
  for (const name of ["export.txt", ".git"]) assert.ok(!existsSync(join(first, name)));
  assert.equal(readFileSync(join(second, "export.txt"), "utf8"), "CSV\n");
});

test("a push of the evidence that failed is sent again from the saved commit: without its tags, and without what changed after QA", async (t) => {
  const qa = looked(t);
  const { s, at, origin, events, folder } = qa;
  const temporary = join(s.dir, "tmp");
  const { TMPDIR } = process.env;
  t.after(() => TMPDIR === undefined ? delete process.env.TMPDIR : process.env.TMPDIR = TMPDIR);
  mkdirSync(process.env.TMPDIR = temporary);
  unreachable(s);
  await assert.rejects(s.check(at), /git push.*missing\.git/);
  assert.ok(!records.has("stands/run1/p-m1"));
  // The run goes on in a new container, whose temporary directory is empty.
  rmSync(temporary, { recursive: true });
  mkdirSync(temporary);
  const { path, head } = fromText(s.journal.get("commit-shots-1-1")).value;
  git(path, "config", "push.followTags", "true");
  git(path, "tag", "-am", "local", "local");
  writeFileSync(join(folder("qa-1-1"), "export.txt"), "changed after QA\n");
  reachable(s);
  s.restart();
  assert.equal((await s.check(at)).shown, null);
  assertPublished(qa);
  assert.equal(git(origin, "rev-parse", BRANCH), head);
  assert.equal(git(origin, "tag"), "");
  assert.ok(!existsSync(path));
  assert.deepEqual(events(), ["up", "down"]);
});

test("a second bad capture ends the check, and a replay cannot extend the budget", async (t) => {
  const { s, at, folder, sent, report } = looked(t);
  s.qa = (at) => {
    writeFileSync(join(at, "export.txt"), "short");
    return states("pass");
  };
  for (let pass = 0; pass < 2; pass++) {
    s.restart();
    const { stored } = await s.check(at);
    assert.equal(stored.disposition, "stopped");
    assert.match(stored.outcome, /QA evidence rejected again/);
    assert.ok(!records.has("stands/run1/p-m1"));
    assert.ok(!sent());
  }
  const sessions = ["qa-1-1", "qa-1-1-recapture"];
  assert.deepEqual(Object.keys(s.briefs), sessions);
  for (const name of sessions) {
    assert.match(s.journal.get(name.replace("qa", "shots")).reason, /size changed/);
    assert.equal(readFileSync(join(folder(name), "export.txt"), "utf8"), "short");
  }
  assert.doesNotMatch(report(), /size changed/);
});

test("after a refused comment and a lost reply to the next one, a resume finds the report by its marker, and the evidence is pushed once", async (t) => {
  const qa = looked(t);
  const { s, at, report } = qa;
  let pushes = 0, attempts = 0;
  commands.on = (file, args) => { if (file === "git" && args[0] === "push") pushes++; };
  s.hub.on = (args, go) => {
    if (!args.at(-1).endsWith("<!-- t3 program p m1 qa-1 -->")) return go();
    return ++attempts === 1 ? refused("rejected") : (go(), refused("reply lost"));
  };
  s.report = "Checked the CSV. ".repeat(5000);
  await assert.rejects(s.check(at), /reply lost/);
  assert.match(s.journal.get("gh-qa-1-1").reason, /rejected/);
  assert.ok(!records.has("stands/run1/p-m1"));
  s.restart();
  assert.equal((await s.check(at)).shown, null);
  assert.deepEqual([pushes, attempts], [1, 2]);
  assert.equal(s.hub.written.filter((c) => /QA 1 of milestone 1/.test(c.body)).length, 1);
  // The start of a long report holds the link to every file.
  assert.match(report(), /text shortened/);
  assert.ok(report().includes(`[QA evidence](${URL}/tree/${git(`${s.root}.git`, "rev-parse", BRANCH)})`));
});

test("a delivery that failed stopped the stand: a milestone QA sends back has none left to stop", async (t) => {
  const { s, at, events } = looked(t);
  s.qa = states("fail");
  let builds = 0;
  const check = () => s.check(at, () => Effect.sync(() => (builds++, { built: { runId: "again" }, stored: null })));
  unreachable(s);
  await assert.rejects(check(), /git push.*missing\.git/);
  reachable(s);
  s.restart();
  assert.equal((await check()).stored, null);
  assert.equal(builds, 1);
  assert.deepEqual(events(), ["up", "down"]);
  assert.ok(s.journal.has("stand-down-gh-shots-1-1") && !s.journal.has("stand-down-1-1"));
});

for (const [first, second] of [["pass", "blocked"], ["fail", "pass"]]) {
  test(`a check that said ${first} and lost its capture cannot become ${second} in the next one`, async (t) => {
    const { s, at, sent } = looked(t);
    s.qa = (folder, name) => {
      if (name !== "qa-1-1") return states(second);
      rmSync(join(folder, "export.txt"));
      return states(first);
    };
    const { stored } = await s.check(at);
    assert.equal(stored.disposition, "stopped");
    assert.match(stored.outcome, /could not reproduce/);
    assert.ok(!sent());
  });
}

// The person who runs the workflows can have hooks for every repository of the machine.
for (const [what, file, reason] of [["refuses", "refused.txt", /trailing space in refused\.txt/], ["rewrites", "rewritten.txt", /Git changed evidence/]]) {
  test(`evidence a Git hook ${what} is captured again, and the first capture stays as it was`, async (t) => {
    const qa = looked(t);
    const { s, at, folder } = qa;
    const hooks = join(s.dir, "hooks");
    mkdirSync(hooks);
    writeFileSync(join(hooks, "pre-commit"), `#!/bin/sh
      if grep -s ' $' refused.txt; then echo 'trailing space in refused.txt' >&2; exit 1; fi
      if test -f rewritten.txt; then sed -i 's/ *$//' rewritten.txt && git add rewritten.txt; fi
    `, { mode: 0o755 });
    git(s.dir, "config", "--global", "core.hooksPath", hooks);
    s.qa = (folder, name) => {
      const text = name === "qa-1-1" ? "CSV  \n" : "CSV\n";
      writeFileSync(join(folder, file), text);
      return [{ ...states("pass")[0], shot: file, bytes: text.length }];
    };
    assert.equal((await s.check(at)).failed, false);
    assert.match(fromText(s.journal.get("commit-shots-1-1")).reason, reason);
    assertPublished(qa, file);
    assert.equal(readFileSync(join(folder("qa-1-1"), file), "utf8"), "CSV  \n");
  });
}

test("a new capture checks every worktree again before its session starts", async (t) => {
  const { s, at } = looked(t);
  s.qa = (folder) => (rmSync(join(folder, "export.txt")), states("pass"));
  s.before["qa-start-1-1-recapture"] = () => writeFileSync(join(s.root, "dirty"), "");
  await assert.rejects(s.check(at), /Expected a clean milestone/);
  assert.deepEqual(Object.keys(s.briefs), ["qa-1-1"]);
});

test("a preview that lacks a prerequisite after a failed delivery pins the retry to the commits QA saw", async (t) => {
  const { s, at, blocked } = looked(t);
  at.c.input.autoMerge = false;
  unreachable(s);
  await assert.rejects(s.check(at), /missing\.git/);
  reachable(s);
  s.restart();
  const end = await s.check(at);
  assert.equal(end.shown, null);
  writeFileSync(blocked, "");
  const { choice, pinned } = await s.settle(at, end, (spec) => {
    assert.match(spec.why, /stack-up.*75/);
    return "again";
  });
  assert.equal(choice, "again");
  s.commit("moved", "during the question");
  await assert.rejects(s.check(at, null, { ...end.next, pinned }), /Expected a clean milestone/);
  assert.deepEqual(Object.keys(s.briefs), ["qa-1-1"]);
});

test("the result of QA holds one check per planned id, each with an evidence file of its own under the folder and within 500 KiB", () => {
  const folder = "/evidence";
  const result = qaResult([{ id: "A" }, { id: "B" }], folder);
  const said = (...checks) => validate(result, { report: "", checks });
  const pass = { id: "A", expected: "Export", seen: "CSV", state: "pass", shot: "a.txt", bytes: 15 };
  const blocked = { id: "B", expected: "Import", seen: "No address", state: "blocked", shot: "", bytes: 0 };
  for (const checks of [[], [pass], [pass, pass], [pass, { ...blocked, id: "C" }]]) assert.match(said(...checks), /per planned id/);
  assert.equal(said(pass, blocked), true);
  assert.equal(said({ ...blocked, id: "A" }, blocked), true);
  assert.equal(said(pass, { ...pass, id: "B", shot: "b.txt" }), true);
  for (const shot of ["a.txt", "./a.txt", "sub/../a.txt", `${folder}/a.txt`])
    assert.match(said(pass, { ...pass, id: "B", shot }), /separate evidence file/);
  for (const shot of ["../outside.png", "", ".git/hook", "sub/.pre-commit-config.yaml"])
    assert.match(said({ ...pass, shot }, blocked), /under/);
  assert.match(said(pass, { ...blocked, state: "fail" }), /under/);
  assert.match(said({ ...pass, bytes: 501 * 1024 }, blocked), /500 KiB/);
});

test("evidence that is missing, too large or changed after it was read is not committed", async (t) => {
  const s = stand(t);
  const { dir } = s;
  const check = (shot, bytes = 15) => [{ id: "A", state: "pass", shot, bytes }];
  await assert.rejects(evidence(dir, check("missing.txt")).run(), /ENOENT/);
  writeFileSync(join(dir, "large.png"), Buffer.alloc(501 * 1024));
  await assert.rejects(evidence(dir, check("large.png")).run(), /exceeds 500 KiB/);
  const text = "output   \nwas  ";
  writeFileSync(join(dir, "a.txt"), text);
  const hashes = await evidence(dir, check("a.txt", text.length)).run();
  writeFileSync(join(dir, "a.txt"), "different");
  await assert.rejects(commitEvidence("test", s.root, dir, hashes, "qa/p/m4").run(), /original changed/);
});
