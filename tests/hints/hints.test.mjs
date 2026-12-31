// The book of hints of a project: what enters it, who reads it and when a hint ends, on a synthetic clock.
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, beforeEach, mock, test } from "node:test";
import {
  book, books, commit, confirm, evidence, extra, firstId, journal, last, learn, more, other, project, recall, repo, report,
  root, rowsOf, script, session, stage, withdraw, write,
} from "../support/hints.mjs";
import { commands, git, records } from "../support/runtime.mjs";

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
// The book of the project filled with `count` notes, each `noteOf` its number and a confirmed one. The notes' order holds.
const fill = async (count, noteOf) => {
  await share("seed");
  const [[key, value]] = books();
  const notes = Array.from({ length: count }, (_, i) => noteOf(i, value.notes[0]));
  records.set(key, { ...value, notes });
  return notes;
};

test("an offer that cites a file outside the repository or is malformed is rejected, and a dirty or switched checkout stores nothing", async () => {
  symlinkSync(join(other, "tasks.sh"), join(project, "outside"));
  symlinkSync("tasks.sh", join(project, "inside"));
  commit("link");
  for (const file of ["outside", "inside", "../other/tasks.sh", "missing", join(other, "tasks.sh"), ".git/config", "a\\b", "./tasks.sh", "tasks.sh\n"])
    assert.equal((await learn(session(file), [{ ...report, files: [file] }])).rejected, 1);
  const invalid = [null, { ...report, action: "x".repeat(161) }, { ...report, when: "<hints>" }, { ...report, symptom: "a\nb" },
    { ...report, transient: undefined }, { ...report, evidence: "CI passed" }, { ...report, files: [] }];
  for (const [i, r] of invalid.entries()) assert.equal((await learn(session(`bad-${i}`), [r])).rejected, 1);
  write("untracked", "dirty");
  assert.match((await learn(session("dirty"))).reason, /uncommitted/);
  rmSync(join(project, "untracked"));
  git(project, "switch", "-q", "--detach");
  assert.match((await learn(session("changed-branch"))).reason, /branch changed/);
  assert.equal(book(), undefined);
});

test("offers that differ only in the order of their files are one", async () => {
  const withRules = { ...report, files: ["tasks.sh", "AGENTS.md"] };
  const counts = await learn(session("multiple"), [withRules, { ...withRules, files: withRules.files.toReversed() }]);
  assert.equal(counts.accepted, 1);
});

test("an offer counts once, reaches another run unconfirmed, and neither its own evidence nor its action or a claim about CI confirms it", async () => {
  // Each run has its own private handoff.
  const first = session("first", { parent: { begun: "The first handoff" } });
  const duplicate = { ...report, when: "  FILTERING   integration TESTS", files: ["tasks.sh", "tasks.sh"], evidence: more };
  assert.deepEqual(await learn(first, [report, duplicate, { ...report, action: "Another action" }, report]),
    { proposed: 4, accepted: 1, rejected: 3, confirmed: 0, reused: 0, withdrawn: 0 });
  assert.equal(book().notes.length, 1);
  assert.equal((await learn(session("copy"), [duplicate])).confirmed, 0);
  const offered = await recall(first);
  const id = firstId(offered);
  assert.match(offered, /Use the acceptance task.*first\/coder-1\/1@/);
  assert.equal(await recall(session("unconfirmed")), offered);
  assert.equal(journal.get("hints-reviewer-1").shown, 1);
  assert.equal((await learn(session("unseen"), [withdraw(id), confirm(id)])).rejected, 2);
  assert.equal((await learn(first, [confirm(id)], "another")).rejected, 1);
  const { revision } = book();
  assert.equal((await learn(first, [confirm(id, evidence), confirm(id, report.action), confirm(id, "The full CI passed")], "reviewer-1")).rejected, 3);
  assert.equal(book().revision, revision);
});

test("evidence the run was already shown does not confirm a hint, a later session of the run confirms it once for a week, and a third adds nothing", async () => {
  const first = session("first");
  await learn(first);
  const offered = await recall(first, "coder-2");
  const id = firstId(offered);
  const shared = `${offered}\nThe full CI printed ${extra}\nThe owner wrote ${more}`;
  assert.equal((await learn(first, [confirm(id, extra), confirm(id, more)], "coder-2", shared)).rejected, 2);
  await recall(first, "reviewer-2");
  assert.deepEqual(await learn(first, [confirm(id), confirm(id), withdraw("unknown")], "reviewer-2"),
    { proposed: 3, accepted: 1, rejected: 2, confirmed: 1, reused: 0, withdrawn: 0 });
  assert.equal(book().notes[0].expires, 7 * 24 * ms);
  await recall(first, "coder-3");
  assert.equal((await learn(first, [confirm(id, more)], "coder-3")).confirmed, 0);
});

test("a hint reaches a run whose task or files match, whatever its own handoff, and no other project, worktree or CI command", async () => {
  await share("first", report, { parent: { begun: "The first handoff" } });
  assert.match(await recall(session("shared", { parent: { begun: "A private answer" } })), /acceptance/);
  assert.equal(await recall(session("unrelated", { query: "Fix the test" })), "(none)");
  assert.match(await recall(session("path", { query: "Edit tasks.sh" })), /acceptance/);
  assert.equal(await recall(session("other", { cwd: other })), "(none)");
  assert.equal(await recall(session("mismatch", { worktree: other })), "(none)");
  assert.match(journal.get("hints-reviewer-1").reason, /another project/);
  assert.match(await recall(session("same-gate", { ci: "MISE_OVERRIDE_CONFIG_FILENAMES=mise.toml mise run --continue-on-error check" })), /acceptance/);
  assert.equal(await recall(session("other-gate", { ci: "other" })), "(none)");
  assert.equal(journal.get("hints-reviewer-1").invalidated, 0);
});

test("each further run that confirms a hint lengthens its life, and a book whose hints expired goes without a look at the other books", async () => {
  const id = await share("first");
  hour = 45;
  const second = session("second");
  await recall(second);
  assert.deepEqual(await learn(second, [confirm(id, extra), confirm(id, more)], "reviewer-1"),
    { proposed: 2, accepted: 1, rejected: 1, confirmed: 1, reused: 1, withdrawn: 0 });
  assert.equal(book().notes[0].expires, (45 + 7 * 24) * ms);
  hour += 48;
  const third = session("third");
  await recall(third);
  await learn(third, [confirm(id, last)], "reviewer-1");
  assert.equal(book().notes[0].expires, (hour + 30 * 24) * ms);
  hour += 30 * 24 - 1;
  assert.match(await recall(session("read")), /acceptance/);
  hour++;
  const allBooks = mock.method(T3.store, "entries");
  await recall(session("elsewhere", { cwd: other }));
  assert.equal(book().notes.length, 1);
  assert.equal(await recall(session("local-expiry")), "(none)");
  assert.equal(allBooks.mock.callCount(), 0);
  allBooks.mock.restore();
  assert.equal(book(), undefined);
  assert.equal(journal.get("expire-hints").expiredUnused, 0);
});

test("a transient hint is gone within hours, and offers nobody confirmed are swept from all books once per interval", async () => {
  await share("transient", { ...report, transient: true });
  hour = 6;
  assert.equal(await recall(session("gone")), "(none)");
  const unused = session("once");
  await learn(unused);
  await recall(unused);
  hour += 48;
  const allBooks = mock.method(T3.store, "entries");
  for (const [id, expired] of [["collect", 1], ["collect", 1], ["again", 0]]) {
    await recall(session(id, { cwd: other }));
    assert.equal(journal.get("expire-hints").expiredUnused, expired);
  }
  assert.equal(allBooks.mock.callCount(), 1);
  allBooks.mock.restore();
});

test("a hint ends with a change to a file it cites, on its own branch alone", async () => {
  const base = git(project, "rev-parse", "HEAD");
  await share("local", report, { base });
  git(project, "switch", "-qc", "sibling");
  assert.equal(await recall(session("wrong")), "(none)");
  assert.match(journal.get("hints-reviewer-1").reason, /branch changed/);
  write("tasks.sh", "other command");
  assert.equal(await recall(session("parallel", { branch: "sibling" })), "(none)");
  assert.equal(journal.get("hints-reviewer-1").invalidated, 0);
  git(project, "switch", "-q", "main");
  assert.equal(await recall(session("changed")), "(none)");
  assert.equal(journal.get("hints-reviewer-1").invalidated, 1);
  write("tasks.sh", script);
  assert.match(await recall(session("restored")), /acceptance/);
});

test("a hint ends with a change to the laws, agent maps, presets or hooks of the project, and other documents leave it", async () => {
  await share("local");
  for (const file of ["README.md", "docs/usage.md", "engineering/docs/overview.md", "ROADMAP.md"]) {
    write(file, "a revised introduction");
    assert.match(await recall(session(file)), /acceptance/, file);
  }
  for (const file of ["AGENTS.md", "src/AGENTS.md", "src/CLAUDE.md", ".claude/rules/lint.md", "CONTRIBUTING.md", "engineering/laws/tests.md",
    "engineering/laws/web/forms.md", "engineering/presets.toml", "engineering/platform-presets.toml", ".engineering-principles.toml",
    "mise.toml", "tasks.toml", "hk.pkl", ".config/hk.pkl", ".pre-commit-config.yaml", "prek.toml", ".codex/hooks.json", ".claude/settings.json",
  ]) {
    write(file, "");
    assert.equal(await recall(session(file)), "(none)", file);
    const task = ["mise.toml", "tasks.toml"].includes(file);
    assert.equal(journal.get("hints-reviewer-1").outcome, task ? "failed" : undefined, file);
    if (task || file === "AGENTS.md") git(project, "restore", file);
    else rmSync(join(project, file));
  }
  assert.match(await recall(session("restored")), /acceptance/);
  for (const [folder, set] of [[".husky"], ["tools/git", true]]) {
    if (set) git(project, "config", "core.hooksPath", folder);
    write(`${folder}/pre-commit`, "#!/bin/sh\n");
    assert.equal(await recall(session(folder)), "(none)", folder);
    rmSync(join(project, folder), { recursive: true });
  }
  assert.match(await recall(session("unhooked")), /acceptance/);
  write("tasks.toml", 'check = "true"\nsetup = "true"');
  commit("another script");
  assert.equal(await recall(session("scripts")), "(none)");
});

test("a hint ends with a change to the Git hooks that a checkout takes from its Git folder, a folder outside, or its configuration", async () => {
  writeFileSync(join(project, ".git/info/exclude"), "_\npre-commit*\n");
  for (const folder of [join(project, ".git/hooks"), join(project, "_"), project, join(other, "tools")]) {
    const hook = join(folder, "pre-commit");
    mkdirSync(folder, { recursive: true });
    writeFileSync(hook, "#!/bin/sh\n", { mode: 0o755 });
    if (!folder.includes(".git/")) git(project, "config", "core.hooksPath", folder);
    records.clear();
    await share("local");
    assert.match(await recall(session("same")), /acceptance/);
    symlinkSync("gone", join(folder, "pre-commit.old"));
    for (const name of ["pre-commit.sample", "pre-commit.log"]) writeFileSync(join(folder, name), "");
    assert.match(await recall(session("beside")), /acceptance/);
    writeFileSync(hook, "#!/bin/sh\nexit 1\n");
    assert.equal(await recall(session("changed")), "(none)", folder);
    writeFileSync(hook, "#!/bin/sh\n");
    git(project, "config", "hook.lint.command", "lint"), assert.equal(await recall(session("configured")), "(none)", folder);
    git(project, "config", "--unset", "hook.lint.command");
  }
});

test("an agent map that is a link in the checkout counts by its text, and one that leads out of it stops an offer", async () => {
  symlinkSync("AGENTS.md", join(project, "CLAUDE.md"));
  commit("link the map");
  await share("linked");
  assert.match(await recall(session("unchanged")), /acceptance/);
  symlinkSync(join(other, "AGENTS.md"), join(project, "AGENTS.override.md"));
  commit("link a map of another project");
  assert.match((await learn(session("external"), [{ ...report, symptom: "Another filter" }])).reason, /rules file could not be fingerprinted/);
});

test("a hint made in an epic reaches a run that works alone unconfirmed, until the laws of their platform change", async () => {
  const law = "engineering/laws/tests.md";
  const platform = repo("platform", { files: { [law]: "Test each filter." }, origin: true });
  write(".engineering-principles.toml", 'platform = "o/platform"\nplatformPath = "../platform"\n');
  const base = commit("connect the platform");
  const branch = "epic/filters";
  const [planned, place] = [platform, project].map((path) => {
    git(path, "worktree", "add", "-qb", branch, `${path}-epic`);
    return `${path}-epic`;
  });
  write("engineering/docs/overview.md", "The plan of the epic", planned);
  commit("plan the epic", planned);
  write("feature", "first change", place);
  commit("feature", place);
  const inEpic = { cwd: project, worktree: place, branch, base, parent: { epic: { platform: planned } } };
  assert.equal((await learn(session("in-epic", inEpic))).accepted, 1);
  assert.equal(await recall(session("unmerged")), "(none)");
  git(project, "merge", "-q", "--ff-only", branch);
  assert.match(await recall(session("alone")), /in-epic\/coder-1/);
  assert.equal(book().notes[0].confirmations.length, 0);

  write(law, "Test each filter by itself.", planned);
  assert.match(await recall(session("uncommitted", inEpic)), /in-epic/);
  commit("change a law", planned);
  assert.equal(await recall(session("next-epic", inEpic)), "(none)");
  // A run that works alone takes the laws of the platform's default branch on origin, as its sessions do.
  const publish = () => git(platform, "push", "-q", "origin", "main");
  write("README.md", "An introduction", platform);
  commit("introduce the platform", platform);
  publish();
  assert.match(await recall(session("same-laws")), /in-epic/);
  // Also for a run that got the project by a link, whose own neighbours are others.
  const by = join(root, "by-link");
  symlinkSync(project, by);
  assert.match(await recall(session("same-laws-by-link", { by })), /in-epic/);
  write(law, "Test all filters together.", platform);
  commit("change a law", platform);
  // The plugin takes the default branch as it is here, also where nobody has pushed or merged it.
  assert.equal(await recall(session("unpublished")), "(none)");
  publish();
  assert.equal(await recall(session("published")), "(none)");
  git(platform, "reset", "-q", "--hard", "HEAD~");
  assert.match(await recall(session("behind")), /in-epic/);
  git(platform, "reset", "-q", "--hard", "origin/main");
  assert.equal(await recall(session("published-by-link", { by })), "(none)");
  // The presets of the platform are for the sessions of a member as well.
  assert.equal((await learn(session("under-presets"), [{ ...report, symptom: "Another omission" }])).accepted, 1);
  assert.match(await recall(session("same-presets")), /under-presets/);
  const known = await session("waiting").recall("reviewer-1").run();
  write("engineering/platform-presets.toml", '[coder]\nwithin = ["../src"]\n', platform);
  commit("chore: add presets", platform);
  publish();
  assert.equal(await recall(session("new-presets")), "(none)");
  assert.match(await known.lead.now({ head: git(project, "rev-parse", "HEAD") }, Infinity).run(), /\(none\)/);
});

test("a hint ends once its file can start as a program, or no longer can", async () => {
  await share("mode");
  assert.match(await recall(session("same-mode")), /mode\/coder-1/);
  chmodSync(join(project, "tasks.sh"), 0o755);
  commit("fix: let the script start");
  assert.equal(await recall(session("other-mode")), "(none)");
  await learn(session("started"));
  assert.match(await recall(session("still-starts")), /started\/coder-1/);
  // The mode that Git keeps is that of the owner.
  chmodSync(join(project, "tasks.sh"), 0o655);
  commit("fix: keep it from starting");
  const known = await recall(session("starts-no-more"));
  assert.match(known, /mode\/coder-1/);
  assert.doesNotMatch(known, /started\/coder-1/);
});

test("a tag with the name of the branch keeps no hint from its sessions", async () => {
  await share("tagged");
  git(project, "tag", "main");
  assert.match(await recall(session("beside-the-tag")), /tagged\/coder-1/);
});

test("a hint withdrawn after its file changed stays withdrawn when the file is restored", async () => {
  await share("local");
  const correcting = session("correcting");
  const old = firstId(await recall(correcting));
  write("tasks.sh", "a changed filter");
  commit("replace the filter");
  assert.equal((await learn(correcting, [withdraw(old)], "reviewer-1")).withdrawn, 1);
  write("tasks.sh", script);
  commit("restore the filter");
  assert.equal(await recall(session("restored")), "(none)");
});

test("an acknowledgement lost after publication changes nothing on the retry, and a withdrawal that races a confirmation wins", async () => {
  const original = session("original");
  const accepted = await learn(original);
  const saved = structuredClone(book());
  hour++;
  assert.deepEqual(await learn(original), accepted);
  assert.deepEqual(book(), saved);
  const originalId = firstId(await recall(original));
  await learn(original, [confirm(originalId)], "reviewer-1");
  const slow = session("slow");
  const fast = session("fast");
  await recall(slow);
  await recall(fast);
  const { transaction } = T3.store;
  T3.store.transaction = (body) => Effect.gen(function* () {
    T3.store.transaction = transaction;
    const result = yield* Effect.promise(() => learn(fast, [confirm(originalId, more), withdraw(originalId), report], "reviewer-1"));
    assert.deepEqual(result, { proposed: 3, accepted: 1, rejected: 2, confirmed: 0, reused: 0, withdrawn: 1 });
    return yield* body;
  });
  assert.deepEqual(await learn(slow, [confirm(originalId, last)], "reviewer-1"), { proposed: 1, accepted: 0, rejected: 1, confirmed: 0, reused: 0, withdrawn: 0 });
  assert.equal(await recall(session("later")), "(none)");
  assert.equal((await learn(session("reoffer"), [report])).rejected, 1);
  assert.equal((await learn(fast, [withdraw(originalId)], "reviewer-1")).withdrawn, 1);
  assert.equal(book().notes[0].withdrawn.length, 1);
});

test("a withdrawal counts also where another run confirms the hint while it is on its way", async () => {
  const original = session("original"), slow = session("slow"), fast = session("fast");
  await learn(original);
  const id = firstId(await recall(original));
  await recall(slow);
  await recall(fast);
  const { transaction } = T3.store;
  T3.store.transaction = (body) => Effect.gen(function* () {
    T3.store.transaction = transaction;
    assert.equal((yield* Effect.promise(() => learn(fast, [confirm(id)], "reviewer-1"))).confirmed, 1);
    return yield* body;
  });
  const counts = await learn(slow, [withdraw(id)], "reviewer-1");
  assert.deepEqual([counts.withdrawn, counts.conflict], [1, undefined]);
  assert.equal(await recall(session("later")), "(none)");
  assert.equal((await learn(session("reoffer"), [report])).rejected, 1);
});

test("two runs that confirm a hint on branches of their own give it a month once both are merged", async () => {
  write("notes", "work");
  commit("chore: work");
  const id = await share("first");
  for (const [n, [branch, text]] of [["one", more], ["two", last]].entries()) {
    hour = n + 1;
    git(project, "switch", "-qc", branch, "main");
    write(branch, "work");
    commit("feat: work");
    const run = session(branch, { branch });
    await recall(run);
    assert.equal((await learn(run, [confirm(id, text)], "reviewer-1")).confirmed, 1);
  }
  git(project, "switch", "-q", "main");
  git(project, "merge", "-q", "--ff-only", "one");
  hour = 24 * 7;
  assert.match(await recall(session("alone")), /acceptance/);
  hour = 24 * 7 + 1;
  assert.equal(await recall(session("alone-later")), "(none)");
  git(project, "merge", "-q", "--no-edit", "two");
  assert.match(await recall(session("merged")), /acceptance/);
  hour = 24 * 30 + 1;
  assert.match(await recall(session("last-hour")), /acceptance/);
  hour++;
  assert.equal(await recall(session("over")), "(none)");
});

test("a hint and its withdrawal reach the main branch only with the merge of their milestone branch", async () => {
  const base = git(project, "rev-parse", "HEAD");
  const topic = "milestone/p-m1";
  git(project, "switch", "-qc", topic);
  write("feature", "first change");
  commit("feature");
  const feature = await share("feature", report, { branch: topic, base });
  git(project, "switch", "-q", "main");
  assert.equal(await recall(session("before-merge")), "(none)");
  git(project, "merge", "-q", "--ff-only", topic);
  const next = "milestone/p-m2";
  git(project, "switch", "-qc", next);
  write("feature", "second change");
  commit("second feature");
  const revoke = session("revoke", { branch: next, base });
  assert.match(await recall(revoke), /feature\/coder-1/);
  await learn(revoke, [withdraw(feature)], "reviewer-1");
  assert.equal(await recall(session("later", { branch: next })), "(none)");
  git(project, "switch", "-q", "main");
  assert.match(await recall(session("prior")), /feature\/coder-1/);
  git(project, "merge", "-q", "--ff-only", next);
  assert.equal(await recall(session("following")), "(none)");
});

test("after a squash the topic branch's withdrawal does not count on main, and a fresh clone lacks its source too", async () => {
  await share("shared");
  const obsolete = await share("obsolete", { ...report, symptom: "Old filter" }, { query: "Old filter" });
  git(project, "switch", "-qc", "topic-work");
  write("feature", "topic change");
  commit("topic change");
  const topicLoop = session("topic", { branch: "topic-work" });
  await recall(topicLoop);
  assert.equal((await learn(topicLoop, [withdraw(obsolete)], "reviewer-1")).withdrawn, 1);
  await share("new", { ...report, symptom: "New filter" }, { branch: "topic-work", query: "New filter" });
  git(project, "switch", "-q", "main");
  git(project, "merge", "-q", "--squash", "topic-work");
  commit("squash");
  const squashed = await recall(session("squashed"));
  assert.match(squashed, /obsolete\/coder-1/);
  assert.doesNotMatch(squashed, /new\//);
  const source = `${project}-source`;
  renameSync(project, source);
  git(root, "clone", "-q", "--no-local", "--single-branch", source, project);
  const remaining = await recall(session("remaining"));
  assert.match(remaining, /shared\/coder-1/);
  assert.doesNotMatch(remaining, /obsolete|new\//);
});

test("a competing action can miss the query, but its withdrawal still suppresses the same key", async () => {
  await fill(2, (i, seed) => i ? { ...seed, id: "rival", confirmations: [], withdrawn: [{ head: seed.head, branch: "" }] }
    : { ...seed, action: "Try narrowfilter" });
  assert.equal(await recall(session("after", { query: "narrowfilter" })), "(none)");
});

test("ancestry is read once for each hint of a book and again for the one confirmed, and the checkout is checked again before the write", async () => {
  const notes = await fill(4, (i, seed) => {
    const head = git(project, "rev-parse", "HEAD");
    write("counter", String(i));
    commit("next");
    return { ...seed, head, id: String(i), symptom: `integration ${i}`, confirmations: [{ ...seed.confirmations[0], head }] };
  });
  let checks = 0;
  let race = false;
  let statuses = 0;
  commands.on = (file, args) => {
    if (file === "git" && args[0] === "merge-base") checks++;
    if (file === "git" && args.includes("status") && race && ++statuses === 2) write("tasks.sh", "stale");
  };
  assert.equal(await recall(session("miss", { query: "unrelated" })), "(none)");
  assert.equal(checks, 0);
  const consumer = session("consumer");
  const chosen = firstId(await recall(consumer));
  assert.equal(checks, notes.length);
  assert.equal((await learn(consumer, [confirm(chosen, more)], "reviewer-1")).reused, 1);
  assert.equal(checks, notes.length + 1);
  const racing = session("racing");
  await recall(racing);
  race = true;
  assert.match((await learn(racing, [confirm(chosen, last)], "reviewer-1")).reason, /uncommitted/);
});

test("a brief gets three hints at most, and one that does not fit gives its place to a shorter one", async () => {
  const budget = session("budget");
  await learn(budget, [1, 2, 3].map((k) => ({ ...report, symptom: `case ${k}` })));
  await learn(budget, [{ ...report, symptom: "case 4" }], "coder-2");
  assert.equal(rowsOf(await recall(budget)).length, 3);
  const long = [1, 2, 3].map((k) => ({ ...report, symptom: "z".repeat(115) + k, action: "a".repeat(160), when: "w".repeat(100) }));
  await learn(budget, long, "coder-3");
  const bounded = await recall(session("reader", { query: "tasks.sh" }));
  assert.ok(bounded.length <= 1400);
  assert.deepEqual(rowsOf(bounded).map((row) => row.symptom), [long[0].symptom, long[1].symptom, "case 4"]);
});

const proven = (seed, i, at) => ({ ...seed, id: String(i), symptom: `case ${i}`, confirmations: [{ ...seed.confirmations[0], at }] });
test("a full book gives the place of its oldest offer to a new one, never that of a confirmed hint, and the latest confirmation ranks first", async () => {
  await fill(48, (i, seed) => ({ ...proven(seed, i, i), at: 48 - i, ...(i < 46 && { confirmations: [] }) }));
  hour++;
  assert.equal((await learn(session("full"), [{ ...report, symptom: "one more" }])).accepted, 1);
  const kept = book().notes;
  assert.equal(kept.length, 48);
  assert.deepEqual(kept.slice(0, 2).map((n) => n.id), ["47", "46"]);
  assert.ok(kept.some((n) => n.symptom === "one more"));
  assert.ok(!kept.some((n) => n.id === "45"));
});

test("an offer that a book full of confirmed hints has no place for is counted as rejected", async () => {
  await fill(48, (i, seed) => proven(seed, i, i));
  const counts = await learn(session("full"), [{ ...report, symptom: "no place" }]);
  assert.deepEqual([counts.accepted, counts.rejected], [0, 1]);
  assert.ok(book().notes.length === 48 && !book().notes.some((n) => n.symptom === "no place"));
});
