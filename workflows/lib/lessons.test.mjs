// The book of hints of a project: what enters it, who reads it and when a hint ends, on a synthetic clock.
import assert from "node:assert/strict";
import { renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, mock, test } from "node:test";
import { commands, records } from "./test-runtime.mjs";
import {
  root, project, other, git, commit, write, task, evidence, extra, more, last, script, report, confirm, withdraw,
  journal, session, recall, learn, book, firstId,
} from "./test-lessons.mjs";

const { finishLessons } = await import("./lessons.mjs");
let hour = 0;
const ms = 3600000;
mock.method(Date, "now", () => hour * ms);
after(() => mock.restoreAll());
const share = async (id, item = report, options) => {
  const who = session(id, options);
  await learn(who, [item]);
  const key = firstId(await recall(who));
  assert.equal((await learn(who, [confirm(key)], "reviewer-1")).confirmed, 1);
  return key;
};
// What a scenario leaves to the ones after it: the run that offers and its hint, the spy on the books, a commit of
// the project, and a stored book with one confirmed note.
let first, id, allBooks, base, storeKey, savedBook, seed;

test("an offer that cites a file outside the repository or is malformed is rejected, and a dirty or switched checkout stores nothing", async () => {
  symlinkSync(join(other, "tasks.sh"), join(project, "outside"));
  commit("link");
  for (const file of ["outside", "../other/tasks.sh", "missing", join(other, "tasks.sh"), ".git/config", "a\\b", "./tasks.sh", "tasks.sh\n"])
    assert.equal((await learn(session(file), [{ ...report, files: [file] }])).rejected, 1);
  const invalid = [null, { ...report, action: "x".repeat(161) }, { ...report, when: "<hints>" }, { ...report, symptom: "a\nb" },
    { ...report, transient: undefined }, { ...report, evidence: "CI passed" }, { ...report, files: [] }];
  for (const [i, r] of invalid.entries()) assert.equal((await learn(session(`bad-${i}`), [r])).rejected, 1);
  write("untracked", "dirty");
  assert.match((await learn(session("dirty"))).reason, /uncommitted/);
  rmSync(join(project, "untracked"));
  git(project, "switch", "--detach");
  assert.match((await learn(session("changed-branch"))).reason, /branch changed/);
  git(project, "switch", "main");
  assert.equal(book(), undefined);
});

test("offers that differ only in the order of their files are one", async () => {
  const multiple = session("multiple");
  const withRules = { ...report, files: ["tasks.sh", "AGENTS.md"] };
  assert.equal((await learn(multiple, [withRules, { ...withRules, files: withRules.files.toReversed() }])).accepted, 1);
});

test("an offer counts once, stays private to its run, and neither its own evidence nor its action or a claim about CI confirms it", async () => {
  records.clear();

  // Each run has its own answers of the owner and its own private handoff.
  first = session("first", { answers: ["Keep the unit runner"], begun: "The first handoff" });
  const duplicate = { ...report, when: "  FILTERING   integration TESTS", files: ["tasks.sh", "tasks.sh"], evidence: more };
  assert.deepEqual(await learn(first, [report, duplicate, { ...report, action: "Another action" }, report]),
    { proposed: 4, accepted: 1, rejected: 3, confirmed: 0, reused: 0, withdrawn: 0 });
  assert.equal(book().notes.length, 1);
  assert.equal(await recall(session("unconfirmed")), "(none)");
  assert.equal((await learn(session("copy"), [duplicate])).confirmed, 0);
  const offered = await recall(first);
  id = firstId(offered);
  assert.match(offered, /Use the acceptance task.*first\/coder-1\/1@/);
  assert.equal(journal.get("hints-reviewer-1").shown, 1);
  assert.equal((await learn(session("unseen"), [withdraw(id), confirm(id)])).rejected, 2);
  assert.equal((await learn(first, [confirm(id)], "another")).rejected, 1);
  const revision = book().revision;
  assert.equal((await learn(first, [confirm(id, evidence), confirm(id, report.action), confirm(id, "The full CI passed")], "reviewer-1")).rejected, 3);
  assert.equal(book().revision, revision);
  assert.equal(await recall(session("private")), "(none)");
});

test("evidence that hint's run was already shown does not confirm it, a later session of the run confirms it once, and a third adds nothing", async () => {
  const shared = (await recall(first, "coder-2")) + `\nThe full CI printed ${extra}\nThe owner wrote ${more}`;
  assert.equal((await learn(first, [confirm(id, extra), confirm(id, more)], "coder-2", shared)).rejected, 2);
  await recall(first, "reviewer-2");
  assert.deepEqual(await learn(first, [confirm(id), confirm(id), withdraw("unknown")], "reviewer-2"),
    { proposed: 3, accepted: 1, rejected: 2, confirmed: 1, reused: 0, withdrawn: 0 });
  await recall(first, "coder-3");
  assert.equal((await learn(first, [confirm(id, more)], "coder-3")).confirmed, 0);
});

test("that hint, confirmed, reaches a run whose task or files match, whatever its own answers, and no other project, worktree, gate or root", async () => {
  assert.match(await recall(session("shared", { answers: ["Skip integration tests"], begun: "A private answer" })), /acceptance/);
  assert.equal(await recall(session("unrelated", { query: "Fix the test" })), "(none)");
  assert.match(await recall(session("path", { query: "Edit tasks.sh" })), /acceptance/);
  assert.equal(await recall(session("other", { cwd: other })), "(none)");
  assert.equal(await recall(session("mismatch", { worktree: other })), "(none)");
  assert.match(journal.get("hints-reviewer-1").reason, /another project/);
  for (const options of [{ ci: "other" }, { shared: { root: other, head: "start" } }]) {
    assert.equal(await recall(session("policy", options)), "(none)");
    assert.equal(journal.get("hints-reviewer-1").invalidated, 0);
  }
});

test("each further run that confirms that hint lengthens its life, and a book whose hints expired goes without a look at the other books", async () => {
  hour = 45;
  const second = session("second");
  await recall(second);
  assert.equal(book().notes[0].expires, 48 * ms);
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
  allBooks = mock.method(T3.store, "entries");
  await recall(session("elsewhere", { cwd: other }));
  assert.equal(book().notes.length, 1);
  assert.equal(await recall(session("local-expiry")), "(none)");
  assert.equal(allBooks.mock.callCount(), 0);
  assert.equal(book(), undefined);
  assert.equal(journal.get("expire-hints").expiredUnused, 0);
});

test("a transient hint is gone within hours, and offers nobody confirmed are swept from all books once per interval", async () => {
  await share("transient", { ...report, transient: true });
  hour += 6;
  assert.equal(await recall(session("gone")), "(none)");
  const unused = session("once");
  await learn(unused);
  await recall(unused);
  hour += 48;
  const collect = session("collect", { cwd: other });
  await recall(collect);
  assert.equal(journal.get("expire-hints").expiredUnused, 1);
  await recall(session("collect", { cwd: other }));
  assert.equal(journal.get("expire-hints").expiredUnused, 1);
  await recall(session("again"));
  assert.equal(journal.get("expire-hints").expiredUnused, 0);
  assert.equal(allBooks.mock.callCount(), 1);
  allBooks.mock.restore();
});

test("a hint ends with a change to a file it cites or to a rules file, in its scope: another branch or the overview does not count", async () => {
  base = git(project, "rev-parse", "HEAD").toString().trim();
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
  write("engineering/system/overview.md", "a revised introduction");
  assert.match(await recall(session("overview")), /acceptance/);
  for (const file of ["AGENTS.md", "engineering/system/rules.md", "engineering/system/rules/lint.md",
    "engineering/rules-code.md", "engineering/rules-tests.md", "engineering/rules-docs.md",
    "engineering/development.md", "engineering/decisions.md", "src/CLAUDE.md", ".codex/hooks.json", "t3.json"]) {
    write(file, "new policy");
    assert.equal(await recall(session(file)), "(none)", file);
    if (file === "AGENTS.md") write(file, "Use lint --fix");
    else rmSync(join(project, file));
  }
  rmSync(join(project, "engineering/system/overview.md"));
});

test("a hint withdrawn after its file changed stays withdrawn when the file is restored", async () => {
  const correcting = session("correcting");
  const old = firstId(await recall(correcting));
  write("tasks.sh", "a changed filter");
  commit("replace the filter");
  assert.equal((await learn(correcting, [withdraw(old)], "reviewer-1")).withdrawn, 1);
  write("tasks.sh", script);
  commit("restore the filter");
  assert.equal(await recall(session("restored")), "(none)");
});

test("a guide that AGENTS.md points to or git marks as a rule ends a hint when it gains a rule, and one that cannot be read stops an offer", async () => {
  const guide = { cwd: other };
  writeFileSync(join(root, "global"), "AGENTS.md t3-rule\nREADME.md t3-rule\n");
  git(other, "config", "core.attributesFile", join(root, "global"));
  write("AGENTS.md", "Follow [development](CONTRIBUTING.md).", other);
  for (const file of ["CONTRIBUTING.md", "engineering/development.md", "engineering/reviews.md", "engineering/rules/code.md", " ../build.rst"]) {
    records.clear();
    // Trimming the leading space would turn the declared guide into a path outside the Git root.
    if (file.endsWith(".rst")) write(".gitattributes", `"${file}" t3-rule\n`, other);
    write(file, "Use the integration filter.", other);
    commit("guide", other);
    await share("guide", report, guide);
    assert.match(await recall(session("unchanged", guide)), /acceptance/);
    if (file.endsWith(".rst")) {
      write("README.md", "A product introduction.", other);
      commit("overview", other);
      assert.match(await recall(session("unrelated", guide)), /acceptance/);
    }
    write(file, "Run integration cases individually.", other);
    commit("amend guide", other);
    assert.equal(await recall(session("new-rule", guide)), "(none)", file);
    assert.equal(journal.get("hints-reviewer-1").shown, 0);
  }
  symlinkSync(join(project, "tasks.sh"), join(other, "external"));
  write(".gitattributes", "external t3-rule\n", other);
  commit("external guide", other);
  assert.match((await learn(session("external", guide))).reason, /rules file could not be fingerprinted/);
});

test("an acknowledgement lost after publication changes nothing on the retry, and a withdrawal that races a confirmation wins", async () => {
  records.clear();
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
  const transaction = T3.store.transaction;
  T3.store.transaction = (body) => Effect.gen(function* () {
    T3.store.transaction = transaction;
    const result = yield* Effect.promise(() => learn(fast, [confirm(originalId, more), withdraw(originalId), report], "reviewer-1"));
    assert.deepEqual(result, { proposed: 3, accepted: 1, rejected: 2, confirmed: 0, reused: 0, withdrawn: 1 });
    return yield* body;
  });
  assert.equal((await learn(slow, [confirm(originalId, last)], "reviewer-1")).conflict, 1);
  assert.equal(await recall(session("later")), "(none)");
  assert.equal((await learn(session("reoffer"), [report])).rejected, 1);
  assert.equal((await learn(fast, [withdraw(originalId)], "reviewer-1")).withdrawn, 1);
  assert.equal(book().notes[0].withdrawn.length, 1);
});

test("a withdrawal alone keeps the key reserved, and closing one run does not discard a concurrent run's private offer", async () => {
  records.clear();
  const withdrawing = session("withdrawing");
  await learn(withdrawing);
  await learn(withdrawing, [withdraw(firstId(await recall(withdrawing)))], "reviewer-1");
  const concurrent = session("concurrent");
  await learn(concurrent, [{ ...report, symptom: "Other integration symptom" }]);
  await finishLessons(project, "withdrawing").run();
  assert.equal((await learn(session("again"), [report])).rejected, 1);
  assert.match(await recall(concurrent), /Other integration symptom/);
});

test("a hint and its withdrawal reach the main branch only with the merge of their milestone branch", async () => {
  records.clear();
  const topic = "milestone/p-m1";
  git(project, "switch", "-qc", topic);
  write("feature", "first change");
  commit("feature");
  const feature = await share("feature", report, { branch: topic, base });
  git(project, "switch", "-q", "main");
  assert.equal(await recall(session("before-merge")), "(none)");
  git(project, "merge", "--ff-only", topic);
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
  git(project, "merge", "--ff-only", next);
  assert.equal(await recall(session("following")), "(none)");
});

test("after a squash the topic branch's withdrawal does not count on main, and a fresh clone lacks its source too", async () => {
  records.clear();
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
  git(project, "merge", "--squash", "topic-work");
  commit("squash");
  const squashed = await recall(session("squashed"));
  assert.match(squashed, /obsolete\/coder-1/);
  assert.doesNotMatch(squashed, /new\//);
  const source = join(root, "o", "source");
  renameSync(project, source);
  git(root, "clone", "--no-local", "--single-branch", source, project);
  const remaining = await recall(session("remaining"));
  assert.match(remaining, /shared\/coder-1/);
  assert.doesNotMatch(remaining, /obsolete|new\//);
  await share("fresh", { ...report, symptom: "Another filter" }, { query: "Another filter" });
});

test("a competing action can miss the query, but its withdrawal still suppresses the same key", async () => {
  records.clear();
  await share("before");
  [storeKey, savedBook] = [...records].find(([, value]) => value.notes);
  [seed] = savedBook.notes;
  const rival = { ...seed, id: "rival", confirmations: [], withdrawn: [{ head: seed.head, branch: "" }] };
  records.set(storeKey, { ...savedBook, notes: [{ ...seed, action: "Try narrowfilter" }, rival] });
  assert.equal(await recall(session("after", { query: "narrowfilter" })), "(none)");
});

test("ancestry is read once for each hint of that book and again for the one confirmed, and the checkout is checked again before the write", async () => {
  const notes = [];
  for (let i = 0; i < 4; i++) {
    const sha = git(project, "rev-parse", "HEAD").toString().trim();
    notes.push({ ...seed, head: sha, id: String(i), symptom: "integration " + i,
      confirmations: [{ ...seed.confirmations[0], head: sha }] });
    write("counter", String(i));
    commit("next");
  }
  records.set(storeKey, { ...savedBook, notes });
  let checks = 0;
  let race = false;
  let statuses = 0;
  commands.on = (file, args) => {
    if (file === "git" && args[0] === "merge-base") checks++;
    if (file === "git" && args.includes("status") && race && ++statuses === 2) write("tasks.sh", "stale");
  };
  try {
    assert.equal(await recall(session("miss", { query: "unrelated" })), "(none)");
    assert.equal(checks, 0);
    const consumer = session("consumer");
    const chosen = firstId(await recall(consumer));
    assert.equal(checks, notes.length);
    assert.equal((await learn(consumer, [confirm(chosen, more)], "reviewer-1")).reused, 1);
    assert.equal(checks, notes.length + 1);
    const after = session("racing");
    await recall(after);
    race = true;
    assert.match((await learn(after, [confirm(chosen, last)], "reviewer-1")).reason, /uncommitted/);
  } finally {
    commands.on = null;
  }
  write("tasks.sh", script);
});

const budget = session("budget");
test("a book keeps a bounded number of notes, and a brief a bounded number and length of hints", async () => {
  records.clear();
  for (let i = 0; i < 17; i++) {
    const items = [1, 2, 3].map((k) => ({ ...report, symptom: `case ${i}-${k}` }));
    await learn(budget, items, `coder-${i}`);
  }
  assert.equal(book().notes.length, 48);
  const shown = await recall(budget);
  assert.equal(shown.split("\n").length, 3);
  const long = [1, 2, 3].map((k) => ({ ...report, symptom: "z".repeat(115) + k, action: "a".repeat(160), when: "w".repeat(100) }));
  await learn(budget, long, "coder-18");
  const bounded = await recall(session("budget", { query: "tasks.sh" }));
  assert.ok(bounded.length <= 1400 && bounded.includes("zzzz"));
});

const proven = (n, at) => ({ ...n, confirmations: [{ ...seed.confirmations[0], at }] });
test("at the limit of that book a new offer evicts an older offer, never a confirmed hint, and the later confirmation ranks first", async () => {
  const [fullKey, full] = [...records].find(([, value]) => value.notes);
  records.set(fullKey, { ...full, notes: [...full.notes.slice(0, -2), proven(full.notes.at(-2), 5), proven(full.notes.at(-1), 9)] });
  assert.equal((await learn(budget, [{ ...report, symptom: "one more" }], "coder-19")).accepted, 1);
  assert.deepEqual(book().notes.slice(0, 2).map((n) => n.id), [full.notes.at(-1).id, full.notes.at(-2).id]);
  assert.ok(book().notes.length === 48 && book().notes.some((n) => n.symptom === "one more"));
});

test("an offer that the book above, full of confirmed hints, has no place for is counted as rejected", async () => {
  const [fullKey, full] = [...records].find(([, value]) => value.notes);
  records.set(fullKey, { ...full, notes: full.notes.map((n, i) => proven(n, i + 1)) });
  const counts = await learn(budget, [{ ...report, symptom: "no place" }], "coder-20");
  assert.deepEqual([counts.accepted, counts.rejected], [0, 1]);
  assert.ok(book().notes.length === 48 && !book().notes.some((n) => n.symptom === "no place"));
});
