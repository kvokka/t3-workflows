// What ends a hint for good: a withdrawal by somebody who got it, and laws that changed under the session that offers one.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, beforeEach, mock, test } from "node:test";
import { book, commit, confirm, firstId, learn, more, project, recall, repo, report, root, script, session, stage, withdraw, write } from "../support/hints.mjs";
import { git } from "../support/runtime.mjs";

const LAW = "engineering/laws/tests.md";
let hour;
const ms = 3600000;
mock.method(Date, "now", () => hour * ms);
after(() => mock.restoreAll());
beforeEach(() => {
  hour = 0;
  stage();
});
// A hint its own run offered and then confirmed in a second session: its id.
const share = async (id, item = report, options) => {
  const who = session(id, options);
  await learn(who, [item]);
  const key = firstId(await recall(who));
  assert.equal((await learn(who, [confirm(key)], "reviewer-1")).confirmed, 1);
  return key;
};
test("nobody offers a hint again that somebody withdrew after a change of its file, neither with that result nor later", async () => {
  const id = await share("offer");
  const repairing = session("repairing");
  assert.equal(firstId(await recall(repairing)), id);
  write("tasks.sh", `${script}\n# repaired`);
  commit("fix: repair the filter");
  assert.deepEqual(await learn(repairing, [withdraw(id), report], "reviewer-1"), { proposed: 2, accepted: 1, rejected: 1, confirmed: 0, reused: 0, withdrawn: 1 });
  assert.equal((await learn(session("again"))).rejected, 1);
  assert.equal(await recall(session("later")), "(none)");
});

test("nobody offers a hint again that somebody withdrew beside or before a change of the project's rules", async () => {
  for (const [i, before] of [true, false].entries()) {
    stage();
    const id = await share(`rules-${i}`);
    const withdrawing = session(`withdrawing-${i}`);
    await recall(withdrawing);
    if (before) assert.equal((await learn(withdrawing, [withdraw(id)], "reviewer-1")).withdrawn, 1);
    write("AGENTS.md", `Other rules ${i}`);
    commit("docs: change the rules");
    if (!before) assert.equal((await learn(withdrawing, [withdraw(id)], "reviewer-1")).withdrawn, 1);
    assert.equal((await learn(session(`again-${i}`))).rejected, 1);
    git(project, "rm", "-q", "AGENTS.md");
    commit("docs: the rules of before");
    assert.equal(await recall(session(`later-${i}`)), "(none)");
  }
});

test("a withdrawn hint takes an older copy of it along, also one from other rules or another state of its file", async () => {
  for (const file of ["AGENTS.md", "tasks.sh"]) {
    stage();
    const before = file === "tasks.sh" ? script : "Rules";
    write(file, before);
    if (file === "AGENTS.md") commit("docs: rules");
    await share(`first-${file}`);
    write(file, `${before}\n# more`);
    commit("change");
    await learn(session(`newer-${file}`));
    const back = session(`back-${file}`);
    await recall(back);
    write(file, before);
    commit("restore");
    const newer = book().notes.find(({ source }) => source.startsWith(`newer-${file}/`)).id;
    assert.equal((await learn(back, [withdraw(newer)], "reviewer-1")).withdrawn, 1);
    assert.equal(await recall(session(`after-${file}`)), "(none)");
  }
});

test("a withdrawal counts also at a commit whose CI command or connection nobody can read, where no hint holds", async () => {
  for (const [file, text] of [["t3.json", '{"scripts":[]}'], [".engineering-principles.toml", "[platform"]]) {
    stage();
    const id = await share(`broken-${file}`);
    const who = session(`who-${file}`);
    await recall(who);
    write(file, text);
    commit("break it");
    assert.equal(await recall(session(`meanwhile-${file}`)), "(none)");
    assert.equal((await learn(who, [withdraw(id)], "reviewer-1")).withdrawn, 1);
    git(project, "revert", "--no-edit", "HEAD");
    assert.equal(await recall(session(`later-${file}`)), "(none)");
  }
});

test("a withdrawn hint stays away after its own copy has ended, while an older one with more confirmations would still hold", async () => {
  const id = await share("first");
  const other = session("second");
  await recall(other);
  assert.equal((await learn(other, [confirm(id, more)], "reviewer-1")).confirmed, 1);
  hour = 24;
  write("tasks.sh", `${script}\n# more`);
  commit("change");
  await learn(session("newer"));
  const back = session("back");
  await recall(back);
  write("tasks.sh", script);
  commit("restore");
  const newer = book().notes.find(({ source }) => source.startsWith("newer/")).id;
  assert.equal((await learn(back, [withdraw(newer)], "reviewer-1")).withdrawn, 1);
  for (hour of [25, 73, 200]) assert.equal(await recall(session(`at-${hour}`)), "(none)", `${hour}`);
});

test("a session offers no hint once the laws of its platform have changed since its start, or where nobody can read them", async () => {
  const platform = repo("laws-platform", { files: { [LAW]: "Use acceptance." }, origin: true });
  write(".engineering-principles.toml", `platform = "o/laws-platform"\nplatformPath = "../laws-platform"\n`);
  commit("connect");
  const during = session("during");
  await recall(during);
  write(LAW, "Never use acceptance.", platform);
  commit("change a law", platform);
  assert.deepEqual([(await learn(during, [report], "reviewer-1")).accepted, await recall(session("after"))], [0, "(none)"]);
  const next = session("next");
  await recall(next);
  assert.equal((await learn(next, [report], "reviewer-1")).accepted, 1);
  assert.match(await recall(session("same")), /next\/reviewer-1/);
  write("t3.json", "{");
  commit("break the scripts");
  const broken = session("broken");
  assert.equal(await recall(broken), "(none)");
  assert.equal((await learn(broken, [{ ...report, symptom: "Another omission" }], "reviewer-1")).accepted, 0);
});

test("a hint of a member without a copy of its platform ends with the next commit of the platform on GitHub, and none holds while nobody can read that", async (t) => {
  write(".engineering-principles.toml", 'platform = "octocat/shop"\n');
  commit("chore: connect");
  const bin = join(root, "remote"), real = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, "git"), `#!/bin/sh\ntest "$1" = ls-remote || exec '${real}' "$@"\ntest "$3" = https://github.com/octocat/shop.git && cat '${bin}/tip'\n`, { mode: 0o755 });
  t.mock.property(process, "env", { ...process.env, PATH: `${bin}:${process.env.PATH}` });
  const tip = (sha) => sha ? writeFileSync(join(bin, "tip"), `${sha.repeat(40)}\tHEAD\n`) : rmSync(join(bin, "tip"));
  tip("1");
  await share("first");
  assert.match(await recall(session("same")), /acceptance/);
  tip();
  assert.equal(await recall(session("offline")), "(none)");
  tip("2");
  assert.equal(await recall(session("moved")), "(none)");
  tip("1");
  assert.match(await recall(session("back")), /acceptance/);
  // Its sessions read the platform there in an epic too, whatever the epic changed in its own checkout of it.
  const copy = repo("copy");
  const inEpic = (id) => session(id, { parent: { epic: { platform: copy } } });
  assert.match(await recall(inEpic("epic")), /acceptance/);
  tip("2");
  assert.equal(await recall(inEpic("epic moved")), "(none)");
});
