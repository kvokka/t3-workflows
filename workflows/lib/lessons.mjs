// A session offers evidence. Only a judge in its worktree can turn that into a hint for a later session.
import { createHash, randomUUID } from "node:crypto";
import { readFile, realpath, stat } from "node:fs/promises";
import { join } from "node:path";
import { rulesOf, rulesStamp } from "./epic-rules.mjs";
import { SUMMARIZER, SUMMARY_TIMEOUT } from "./sessions.mjs";
import { exec, fill, git } from "./shell.mjs";
import { step } from "./step.mjs";

const S = Schema;
const HOUR = 3600000;
const SHORT = 6 * HOUR;
const observation = { symptom: S.String, action: S.String, when: S.String, evidence: S.String, files: S.Array(S.String) };
export const Observations = S.Array(S.Struct(observation));
const Verdict = S.Struct({
  withdraw: S.Array(S.Number),
  keep: S.Array(S.Struct({ report: S.Number, matches: S.Number, terms: S.Array(S.String), temporary: S.Boolean })),
});
const origin = { head: S.String, branch: S.String };
const Note = S.Struct({
  ...observation, terms: S.Array(S.String), source: S.String, runs: S.Array(S.String),
  ...origin, withdrawn: S.Array(S.Struct(origin)), stamp: S.String, at: S.Number, expires: S.Number,
});
const Book = S.Struct({ revision: S.String, changed: S.Number, notes: S.Array(Note) });
const Snapshot = S.Struct({
  revision: S.String, notes: S.Array(Note), head: S.String, at: S.Number,
  reports: S.Array(S.Struct({ ...observation, stamp: S.String })),
});

const digest = (data) => createHash("sha256").update(data).digest("hex");
const prefix = "review-loop/lessons/";
const empty = { revision: "", changed: 0, notes: [] };
const book = (ctx) => T3.store.entry(prefix + digest(ctx.input.project), Book);
const read = (entry) => Effect.map(entry.get, (row) => Option.getOrNull(row) ?? empty);
const replace = (entry, notes) => entry.set({ revision: randomUUID(), changed: Date.now(), notes });

// Also collect abandoned branches. Keep an empty revision until any judge that saw an absent key has timed out.
const sweep = () => T3.store.transaction(Effect.gen(function* () {
  const now = Date.now();
  for (const { key, value } of yield* T3.store.entries(prefix, Book)) {
    const entry = T3.store.entry(key, Book);
    const notes = value.notes.filter((n) => n.expires > now);
    if (!notes.length && value.changed + SHORT <= now) yield* entry.delete;
    else if (notes.length !== value.notes.length) yield* replace(entry, notes);
  }
}));

const line = (s, max) => s.trim().length > 0 && s.length <= max && !/[\x00-\x1f<>]/.test(s);
const valid = (n) => line(n.symptom, 120) && line(n.action, 160) && line(n.when, 100) && line(n.evidence, 200) &&
  n.files.length > 0 && n.files.length <= 4 &&
  n.files.every((f) => line(f, 140) && !f.split("/").some((p) => ["", ".", "..", ".git"].includes(p)));

// Hash what the judge can read, including unstaged edits. Never open a path outside the worktree.
const fingerprint = async (root, name) => {
  const path = join(root, name);
  try {
    if (await realpath(path) !== path) return null;
    const info = await stat(path);
    if (!info.isFile() || info.size > 2 ** 22) return null;
    return digest(await readFile(path));
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
};
const rules = [
  "**/AGENTS.md", "**/AGENTS.override.md", "**/CLAUDE.md", ".claude/rules/**",
  "engineering/system/rules.md", "engineering/system/rules/**",
  "engineering/decisions.md", ".pre-commit-config.yaml", ".codex/hooks.json", ".claude/settings.json", "t3.json",
].map((pattern) => `:(glob)${pattern}`);
const inspect = ({ setup, input, answers, ci }, notes, reports) => Effect.gen(function* () {
  const cwd = setup.worktree;
  if ((yield* git(cwd, "rev-parse", "--abbrev-ref", "HEAD")) !== setup.branch)
    return yield* Effect.fail(new Error("The branch changed"));
  const common = (path) => git(path, "rev-parse", "--path-format=absolute", "--git-common-dir");
  if (cwd !== input.project && (yield* common(cwd)) !== (yield* common(input.project)))
    return yield* Effect.fail(new Error("The worktree belongs to another project"));
  const head = yield* git(cwd, "rev-parse", "HEAD");
  if (reports.length && (yield* git(cwd, "status", "--porcelain")))
    return { head, at: Date.now(), notes: [], reports: [] };
  // At the loop's base there is no commit of the work for another branch to inherit.
  // A later commit carries both observations and withdrawals to its descendants.
  const commits = new Set(notes.flatMap((n) => [n.head, ...n.withdrawn.map((w) => w.head)]));
  commits.delete(head);
  const present = commits.size ? yield* git(cwd, "rev-list", "--no-walk", "--ignore-missing", "--no-abbrev-commit", ...commits, "--") : "";
  const known = new Set([head, ...present.split("\n")]);
  const ancestors = new Set([head]);
  for (const commit of commits) {
    if (!known.has(commit)) continue;
    const check = yield* exec("git", ["merge-base", "--is-ancestor", commit, head], cwd);
    if (check.code === 0) ancestors.add(commit);
    else if (check.code !== 1) return yield* Effect.fail(new Error(check.out));
  }
  // A missing source cannot establish ancestry. A missing withdrawal must not revive its hint.
  const onBranch = (o) => !o.branch || o.branch === setup.branch;
  const visible = notes.filter((n) => onBranch(n) && ancestors.has(n.head) &&
    !n.withdrawn.some((w) => onBranch(w) && (ancestors.has(w.head) || !known.has(w.head))));
  if (!visible.length && !reports.length) return { head, at: Date.now(), notes: [], reports: [] };
  const files = [...new Set([...visible, ...reports].flatMap((n) => n.files))];
  const tracked = (yield* git(cwd, "ls-files", "-z", "--", ...files.map((f) => `:(literal)${f}`))).split("\0");
  const paths = (yield* git(cwd, "ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", ...rules))
    .split("\0").filter(Boolean).sort();
  const hashes = yield* Effect.tryPromise({
    try: async () => {
      const root = await realpath(cwd);
      const map = new Map();
      for (const name of new Set([...paths, ...files.filter((f) => tracked.includes(f))]))
        map.set(name, await fingerprint(root, name));
      return map;
    },
    catch: (error) => error,
  });
  if (paths.some((f) => !hashes.get(f))) return yield* Effect.fail(new Error("A rules file could not be fingerprinted"));
  const shared = input.epic?.rulesStamp;
  if (input.epic && rulesStamp(yield* rulesOf(input.epic.rulesRoot)) !== shared)
    return yield* Effect.fail(new Error("The shared rules changed during this wave"));
  const policy = digest(JSON.stringify([shared, answers, ci, paths.map((f) => [f, hashes.get(f)])]));
  const stamp = (n) => n.files.every((f) => hashes.get(f))
    ? digest(JSON.stringify([policy, n.files.map((f) => [f, hashes.get(f)])])) : "";
  const at = Date.now();
  return {
    at, head, notes: visible.filter((n) => n.expires > at && n.stamp === stamp(n)),
    reports: reports.map((r) => ({ ...r, stamp: stamp(r) })).filter((r) => r.stamp),
  };
});

// No transaction spans git, file reads or a session. A concurrent writer wins over a stale snapshot.
const snapshot = (ctx, reports) => Effect.gen(function* () {
  const entry = book(ctx);
  const before = yield* read(entry);
  if (!before.notes.length && !reports.length) return { revision: before.revision, head: "", at: Date.now(), notes: [], reports };
  const checked = yield* inspect(ctx, before.notes, reports);
  if ((yield* read(entry)).revision !== before.revision) return yield* Effect.fail(new Error("Lessons changed during lookup"));
  return { ...checked, revision: before.revision };
});

const hints = (notes, task) => {
  const words = new Set(task.toLowerCase().match(/[\p{L}\p{N}_./:-]+/gu)?.map((w) => w.replace(/[.:]+$/, "")) ?? []);
  const ranked = notes.map((n) => ({
    n, hits: new Set([...n.terms, ...n.files].map((s) => s.toLowerCase()).filter((s) => words.has(s))).size,
  })).filter((r) => r.hits).sort((a, b) => b.hits - a.hits || b.n.runs.length - a.n.runs.length || b.n.at - a.n.at);
  let text = "";
  for (const { n } of ranked.slice(0, 3)) {
    const row = JSON.stringify({ when: n.when, symptom: n.symptom, action: n.action, files: n.files, source: n.source });
    if (text.length + row.length + 1 <= 1400) text += row + "\n";
  }
  return text.trim() || "(none)";
};

const update = (current, taken, verdict, { run, setup }, name) => {
  const here = { head: taken.head, branch: taken.head === setup.base ? setup.branch : "" };
  const removed = new Set(verdict.withdraw);
  const used = new Set();
  const added = [];
  for (const { report, matches, terms, temporary } of verdict.keep) {
    const item = taken.reports[report - 1];
    const old = taken.notes[matches - 1];
    if (!item || used.has(report) || (matches && (!old || removed.has(matches) || old.runs.includes(run.id)))) continue;
    if (old?.evidence === item.evidence) continue;
    const duplicate = (n) => n.symptom === item.symptom && n.when === item.when;
    if (added.some(duplicate) || taken.notes.some((n, i) => n !== old && !removed.has(i + 1) && duplicate(n))) continue;
    if (terms.length > 5 || terms.some((t) => !line(t, 64) || t.length < 3 || /\s/.test(t))) continue;
    const runs = [...(old?.runs ?? []), run.id];
    const hours = runs.length === 1 ? 48 : runs.length === 2 ? 7 * 24 : 30 * 24;
    const at = taken.at;
    added.push({
      ...item, terms, runs, at, ...here, withdrawn: [], expires: at + (temporary ? SHORT : hours * HOUR),
      source: `${run.id}/${name}/${report}@${taken.head.slice(0, 12)}`,
    });
    used.add(report);
    removed.add(matches);
  }
  const retired = new Set(taken.notes.filter((_, i) => removed.has(i + 1)).map((n) => n.source));
  if (!added.length && !retired.size) return current.notes;
  const rest = current.notes.flatMap((n) => {
    if (!retired.has(n.source)) return [n];
    if (n.head === here.head && (!here.branch || n.branch === here.branch)) return [];
    return [{ ...n, withdrawn: [...n.withdrawn, here] }];
  });
  return [...added, ...rest].slice(0, 48);
};

const publish = (ctx, taken, verdict, name) => Effect.gen(function* () {
  const entry = book(ctx);
  const checked = yield* inspect(ctx, taken.notes, taken.reports);
  if (checked.head !== taken.head || checked.at >= taken.at + SHORT || checked.notes.length !== taken.notes.length ||
      checked.reports.length !== taken.reports.length || checked.reports.some((r, i) => r.stamp !== taken.reports[i].stamp))
    return "Discarded the verdict because its evidence changed or expired";
  return yield* T3.store.transaction(Effect.gen(function* () {
    const current = yield* read(entry);
    if (current.revision !== taken.revision) return "Discarded a superseded verdict";
    const notes = update(current, taken, verdict, ctx, name);
    if (notes !== current.notes) yield* replace(entry, notes);
    return `${notes.length} lessons in this project`;
  }));
});

export const lessons = (ctx) => {
  const { input, setup, task, prompts, workspace, headline, answers, ci } = ctx;
  let first = true;
  const recall = (name) => Effect.gen(function* () {
    const collect = first;
    first = false;
    const result = yield* step.try(`hints-${name}`, { returns: S.String }, Effect.gen(function* () {
      if (collect) yield* sweep();
      if (setup.branch === "HEAD") return "(none)";
      return hints((yield* snapshot(ctx, [])).notes, task);
    }));
    return result.outcome === "done" ? result.value : "(none)";
  });
  const learn = (name, observations) => Effect.gen(function* () {
    const reports = observations.filter(valid).slice(0, 3);
    if (!reports.length || setup.branch === "HEAD") return;
    const result = yield* step.try(`evidence-${name}`, { returns: Snapshot }, snapshot(ctx, reports));
    if (result.outcome !== "done" || !result.value.reports.length) return;
    const taken = result.value;
    const rows = (items) => items.map(({ symptom, action, when, evidence, files }, i) =>
      JSON.stringify({ id: i + 1, symptom, action, when, evidence, files })).join("\n");
    const judge = yield* T3.agent.try(`judge-${name}`, {
      project: input.project, workspace, title: `${headline} · lessons`, model: input.summarizer ?? SUMMARIZER,
      timeout: SUMMARY_TIMEOUT, returns: Verdict,
      brief: fill(prompts.judge, {
        reports: rows(taken.reports), notes: rows(taken.notes) || "(none)", rules: input.epic?.rules ?? "",
        answers: answers.join("\n"), task, ci,
      }),
    });
    if (judge.outcome === "done")
      yield* step.try(`lessons-${name}`, { returns: S.String }, publish(ctx, taken, judge.value, name));
  });
  return { recall, learn };
};
