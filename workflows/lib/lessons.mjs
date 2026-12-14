// Short-lived leads for the next session. A matching file or quotation says nothing about the truth of the advice.
import { createHash, randomUUID } from "node:crypto";
import { readFile, realpath, stat } from "node:fs/promises";
import { join } from "node:path";
import { rulesOf, rulesStamp } from "./epic-rules.mjs";
import { FAULT_LINE, RESULT_HEADING } from "./review-loop-ci.mjs";
import { exec, git, tree } from "./shell.mjs";
import { gateIn } from "./project-map.mjs";
import { OVERVIEW, systemIn } from "./project-system.mjs";
import { READ_RETRY, step, tryPromise } from "./step.mjs";

const S = Schema;
const HOUR = 3600000;
const LIMIT = 48;
const origin = { head: S.String, branch: S.String };
const hint = { id: S.String, when: S.String, symptom: S.String, action: S.String, files: S.Array(S.String), source: S.String };
const Note = S.Struct({
  ...hint, ...origin, policy: S.String, stamp: S.String, run: S.String, proof: S.String,
  at: S.Number, transient: S.Boolean, expires: S.Number,
  confirmations: S.Array(S.Struct({ ...origin, run: S.String, proof: S.String, at: S.Number, expires: S.Number })),
  withdrawn: S.Array(S.Struct(origin)),
});
const Book = S.Struct({ revision: S.String, notes: S.Array(Note) });
const Lookup = S.Struct({ shown: S.Number, invalidated: S.Number, hints: S.Array(S.Struct(hint)) });
const Counts = S.Record(S.String, S.Number);
const digest = (data) => createHash("sha256").update(data).digest("hex");
const prefix = "review-loop/hints/";
const bookKey = (project) => prefix + digest(project);
const book = (project) => T3.store.entry(bookKey(project), Book);
const read = (entry) => Effect.map(entry.get, (row) => Option.getOrNull(row) ?? { revision: "", notes: [] });
const replace = (entry, notes) => entry.set({ revision: randomUUID(), notes });
const unconfirmed = (n) => !n.confirmations.length && !n.withdrawn.length;
const prune = (entry, notes, remove) => {
  const kept = notes.filter((n) => !remove(n));
  if (kept.length === notes.length) return Effect.void;
  return kept.length ? replace(entry, kept) : entry.delete;
};

// The journal owns the counts. Bridge only the gap between a store commit and its acknowledgement.
// The loop writes serially, so only its last write can still be waiting for acknowledgement.
const receipt = (id) => T3.store.entry(`review-loop/receipt/${id}`, S.Struct({ name: S.String, counts: Counts }));
// Private offers have no readers after this run. Release their keys without losing a withdrawal.
export const finishLessons = (project, id) => T3.store.transaction(Effect.gen(function* () {
  const entry = book(project);
  const { notes } = yield* read(entry);
  yield* prune(entry, notes, (n) => n.run === id && unconfirmed(n));
  yield* receipt(id).delete;
}));
const once = (run, name, prepare) => step.try(name, { returns: Counts }, Effect.gen(function* () {
  const last = receipt(run.id);
  const previous = Option.getOrNull(yield* last.get);
  if (previous?.name === name) return previous.counts;
  const write = yield* prepare;
  return yield* T3.store.transaction(Effect.gen(function* () {
    const current = Option.getOrNull(yield* last.get);
    if (current?.name === name) return current.counts;
    const counts = yield* write;
    yield* last.set({ name, counts });
    return counts;
  }));
}));

// The timestamp and deletions share the receipt's transaction across concurrent loops.
const sweep = (project) => Effect.gen(function* () {
  const now = Date.now();
  const last = T3.store.entry("review-loop/last-sweep", S.Number);
  const at = Option.getOrNull(yield* last.get);
  const global = at === null || now - at >= 24 * HOUR;
  const books = global ? yield* T3.store.entries(prefix, Book)
    : [{ key: bookKey(project), value: yield* read(book(project)) }];
  if (global) yield* last.set(now);
  let expiredUnused = 0;
  for (const { key, value } of books) {
    const entry = T3.store.entry(key, Book);
    expiredUnused += value.notes.filter((n) => n.expires <= now && unconfirmed(n)).length;
    yield* prune(entry, value.notes, (n) => n.expires <= now);
  }
  return { expiredUnused };
});

const normalize = (s) => s.normalize("NFKC").trim().toLowerCase().replace(/\s+/gu, " ");
const key = (n) => JSON.stringify([normalize(n.symptom), normalize(n.when), n.files]);
const line = (s, max) => typeof s === "string" && s.length <= max && !!s.trim() && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}<>]/u.test(s);
const path = (f) => line(f, 140) && !/[\\:]/.test(f) &&
  f.split("/").every((p) => p.trim() === p && !["", ".", "..", ".git"].includes(p.toLowerCase()));
const valid = (r, session) => {
  if (!r || !line(r.evidence, 200)) return false;
  if (r.kind !== "offer") return ["confirm", "withdraw"].includes(r.kind) && session?.ids.has(r.id) &&
    (r.kind === "withdraw" || !session.shared.includes(normalize(r.evidence))) &&
    [r.symptom, r.when, r.action, r.files, r.transient].every((v) => v === undefined);
  return r.id === undefined && typeof r.transient === "boolean" && line(r.symptom, 120) && line(r.when, 100) &&
    line(r.action, 160) && Array.isArray(r.files) && r.files.length > 0 && r.files.length <= 4 && r.files.every(path);
};

// Read only regular files under the worktree. Only the hash of a matching line goes into the store.
const fingerprint = async (root, name, evidence) => {
  const file = join(root, name);
  try {
    if (await realpath(file) !== file) return null;
    const info = await stat(file);
    if (!info.isFile() || info.size > 2 ** 22) return null;
    const data = await readFile(file);
    const proofs = new Set();
    if (evidence.size && !data.includes(0)) {
      for (const row of data.toString().split("\n")) {
        const text = row.trim();
        if (text.length >= 12 && evidence.has(text)) proofs.add(text);
      }
    }
    return { hash: digest(data), proofs };
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
};
const rules = [
  "**/AGENTS.md", "**/AGENTS.override.md", "**/CLAUDE.md", ".claude/rules/**",
  "engineering/system/rules.md", "engineering/system/rules/**", "engineering/rules/**",
  "engineering/rules-code.md", "engineering/rules-tests.md", "engineering/rules-docs.md",
  "engineering/decisions.md", "engineering/reviews.md", ".review-guard.json",
  ".pre-commit-config.yaml", ".codex/hooks.json", ".claude/settings.json", "t3.json",
].map((pattern) => `:(glob)${pattern}`);

// A project can keep its own guide anywhere in the checkout. Without a known guide,
// a change to any Markdown file except the system overview can change the rules.
const policyFiles = (cwd) => Effect.gen(function* () {
  // Ignore global attributes and keep every byte of each path, including leading spaces.
  const list = (...patterns) => Effect.gen(function* () {
    const args = ["-c", "core.attributesFile=/dev/null", "ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", ...patterns];
    const result = yield* exec("git", args, cwd, { ...process.env, GIT_ATTR_NOSYSTEM: "1" });
    if (result.code) return yield* Effect.fail(new Error(`git ls-files: ${result.out}`));
    return result.stdout;
  });
  const guides = yield* list("engineering/development.md", ":(attr:t3-rule)");
  const extra = guides ? [] : [":(glob,icase)**/*.md", `:(exclude,literal)${OVERVIEW}`];
  const local = yield* list(...rules, ...extra);
  return [...new Set((guides + local).split("\0").filter(Boolean))].sort();
});

// A base commit alone carries nothing to another branch. Later commits carry evidence and withdrawals
// only to their descendants. A clone missing a possible withdrawal must not revive the hint.
const scoped = (setup, head, notes) => Effect.gen(function* () {
  const branch = (o) => !o.branch || o.branch === setup.branch;
  const now = Date.now();
  const live = notes.filter((n) => branch(n) && n.expires > now);
  const commits = new Set(live.flatMap((n) => [n, ...n.confirmations, ...n.withdrawn].filter(branch).map((o) => o.head)));
  commits.delete(head);
  const present = commits.size ? yield* git(setup.worktree, "rev-list", "--no-walk", "--ignore-missing", "--no-abbrev-commit", ...commits, "--") : "";
  const known = new Set([head, ...present.split("\n")]);
  const ancestors = new Set([head]);
  for (const commit of commits) {
    if (!known.has(commit)) continue;
    const check = yield* exec("git", ["merge-base", "--is-ancestor", commit, head], setup.worktree);
    if (check.code === 0) ancestors.add(commit);
    else if (check.code !== 1) return yield* Effect.fail(new Error(check.out));
  }
  const here = (o) => branch(o) && ancestors.has(o.head);
  return live.filter(here).map((n) => {
    const confirmations = n.confirmations.filter(here);
    const withdrawn = n.withdrawn.some((w) => branch(w) && (!known.has(w.head) || here(w)));
    const expires = Math.max(n.at + (n.transient ? 6 : 48) * HOUR, ...confirmations.map((c) => c.expires));
    return { n, confirmations, withdrawn, expires, recent: confirmations.at(-1)?.at ?? n.at };
  });
});

const headOf = ({ setup, input }, writing = false) => Effect.gen(function* () {
  const cwd = setup.worktree;
  const common = (path) => git(path, "rev-parse", "--path-format=absolute", "--git-common-dir");
  if (cwd !== input.project && (yield* common(cwd)) !== (yield* common(input.project)))
    return yield* Effect.fail(new Error("The worktree belongs to another project"));
  // A read does not need a scan for uncommitted files.
  const state = writing ? yield* tree(cwd) : null;
  const [head, branch] = state ? [state.head, state.branch] :
    (yield* git(cwd, "rev-parse", "HEAD", "--abbrev-ref", "HEAD")).split("\n");
  if (branch === "(detached)" || branch !== setup.branch)
    return yield* Effect.fail(new Error("The branch changed"));
  if (state?.dirty) return yield* Effect.fail(new Error("The worktree has uncommitted changes"));
  return head;
});

const inspect = ({ setup, input }, head, visible, reports = []) => Effect.gen(function* () {
  const cwd = setup.worktree;
  const files = [...new Set([...visible.map(({ n }) => n), ...reports].flatMap((n) => n.files ?? []))];
  const tracked = files.length ? (yield* git(cwd, "ls-files", "-z", "--", ...files.map((f) => `:(literal)${f}`))).split("\0") : [];
  const paths = yield* policyFiles(cwd);
  const evidence = new Set(reports.map((r) => r.evidence.trim()));
  const hashes = yield* Effect.tryPromise({
    try: async () => {
      const root = await realpath(cwd);
      const map = new Map();
      for (const name of new Set([...paths, ...files.filter((f) => tracked.includes(f))]))
        map.set(name, await fingerprint(root, name, evidence));
      return map;
    },
    catch: (error) => error,
  });
  if (paths.some((f) => !hashes.get(f))) return yield* Effect.fail(new Error("A rules file could not be fingerprinted"));
  // A standalone member pins a root commit. Its rules count, as an epic's do, not the commit.
  const pinned = setup.shared && (yield* tryPromise(() => systemIn(setup.shared.root, setup.shared.head)));
  const shared = input.epic?.rulesStamp ?? (pinned && rulesStamp(pinned));
  if (input.epic && rulesStamp(yield* rulesOf(input.epic.rulesRoot)) !== shared)
    return yield* Effect.fail(new Error("The shared rules changed during this wave"));
  const ci = input.ci ?? (yield* tryPromise(() => gateIn(cwd, head, true))).ci;
  // Only what binds every run of the project. A run's own answers and handoff would end the hint with the run.
  const policy = digest(JSON.stringify([shared, ci, paths.map((f) => [f, hashes.get(f).hash])]));
  const stamp = (files) => files.every((f) => hashes.get(f))
    ? digest(JSON.stringify(files.map((f) => [f, hashes.get(f).hash]))) : "";
  if ((yield* git(cwd, "rev-parse", "HEAD")) !== head)
    return yield* Effect.fail(new Error("HEAD changed during hint lookup"));
  const at = Date.now();
  const applicable = visible.filter((v) => v.expires > at && v.n.policy === policy);
  const proofOf = (files, text) => {
    const proof = digest(normalize(text));
    return files.some((f) => hashes.get(f)?.proofs.has(text.trim())) ? proof : null;
  };
  return {
    head, at, policy, stamp, proofOf,
    matching: applicable.filter(({ n }) => n.stamp === stamp(n.files)),
    changed: applicable.filter(({ n, withdrawn }) => !withdrawn && n.stamp !== stamp(n.files)),
  };
});

const words = (s) => normalize(s).match(/[\p{L}\p{N}_./:-]+/gu)?.flatMap((word) => {
  const term = word.replace(/[.:]+$/, "").replace(/:\d+(?::\d+)?$/, "");
  return [term, ...term.split(/[./:_-]+/)];
}) ?? [];
const generic = new Set("the and for that with from when this are use run code test tests fix files file task check error failed fail src lib".split(" "));
const hits = (n, query) => {
  const terms = words(`${n.symptom} ${n.when} ${n.action}`).filter((w) => w.length >= 3 && w.length <= 64 && !generic.has(w));
  return new Set([...terms, ...n.files.map(normalize)].filter((w) => query.has(w))).size;
};
const eligible = (v, run) => !v.withdrawn && (v.n.run === run.id || v.confirmations.length > 0);
const textOf = (hints) => hints.map((h) => JSON.stringify(h)).join("\n") || "(none)";
const select = (ranked) => {
  const hints = [];
  const seen = new Set();
  for (const { identity, row } of ranked.sort((a, b) =>
    b.hits - a.hits || b.count - a.count || b.recent - a.recent)) {
    if (seen.has(identity)) continue;
    seen.add(identity);
    if (textOf([...hints, row]).length <= 1400) hints.push(row);
    if (hints.length === 3) break;
  }
  return hints;
};

// Sibling branches can bring the same key together on a merge.
const available = (matching) => {
  const withdrawn = new Set(matching.filter((v) => v.withdrawn).map((v) => key(v.n)));
  return matching.filter((v) => !withdrawn.has(key(v.n)));
};

// A withdrawal for the same key can suppress a better match with a different action.
const relevant = (notes, include) => {
  const keys = new Set(notes.filter(include).map(key));
  return notes.filter((n) => keys.has(key(n)));
};

// Keep the query local to the journalled lookup. Never store diagnostics, search terms or the list of changed paths.
const lookup = (ctx, { error = "", blocking = [] }) => Effect.gen(function* () {
  const none = { shown: 0, invalidated: 0, hints: [] };
  const entry = book(ctx.input.project);
  const before = yield* read(entry);
  if (!before.notes.length) return none;
  const { worktree, base } = ctx.setup;
  const head = yield* headOf(ctx);
  const query = new Set(words(ctx.task));
  const lines = error.split("\n").filter((line) => line.trim() && line !== RESULT_HEADING);
  const errors = lines.filter((line) => FAULT_LINE.test(line));
  for (const line of [...(errors.length ? errors.slice(-6) : lines.slice(-4)), ...blocking.slice(0, 8)])
    for (const word of words(line.slice(0, 320))) query.add(word);
  for (const args of [["diff", "--name-only", "--no-renames", "-z", base, "--"], ["ls-files", "--others", "--exclude-standard", "-z"]]) {
    const paths = yield* git(worktree, ...args);
    for (const path of paths.split("\0")) {
      if (!path) continue;
      query.add(normalize(path));
      for (const w of words(path)) query.add(w);
    }
  }
  const notes = relevant(before.notes, (n) => (n.run === ctx.run.id || n.confirmations.length) && hits(n, query));
  if (!notes.length) return none;
  const visible = yield* scoped(ctx.setup, head, notes);
  const { matching, changed } = yield* inspect(ctx, head, visible);
  if ((yield* read(entry)).revision !== before.revision)
    return yield* Effect.fail(new Error("Hints changed during lookup"));
  const ranked = available(matching).filter((v) => eligible(v, ctx.run)).map(({ n, confirmations, recent }) => {
    const { id, when, symptom, action, files, source } = n;
    return { identity: key(n), hits: hits(n, query), count: confirmations.length, recent, row: { id, when, symptom, action, files, source } };
  });
  const hints = select(ranked.filter((r) => r.hits));
  const invalidated = changed.filter((v) => eligible(v, ctx.run) && hits(v.n, query)).length;
  return { shown: hints.length, invalidated, hints };
});

// The same threshold as the longest lifetime. The original run cannot corroborate itself for planning.
const STABLE = 2;
const independent = (n, confirmations) => new Set(confirmations.filter((c) => c.run !== n.run).map((c) => c.run)).size;
const candidates = ({ projects, branch, root, task }) => Effect.gen(function* () {
  const ranked = [];
  const query = new Set(words(task));
  let epic;
  for (const { repo, project, worktree } of projects) {
    const entry = book(project);
    const before = yield* read(entry);
    const notes = relevant(before.notes, (n) => !n.transient && independent(n, n.confirmations) >= STABLE);
    if (!notes.length) continue;
    if (root) epic ??= { rulesRoot: root, rulesStamp: rulesStamp(yield* rulesOf(root)) };
    const input = { project, epic };
    const setup = { worktree, branch };
    const ctx = { setup, input };
    const head = yield* headOf(ctx);
    const visible = yield* scoped(setup, head, notes);
    const { matching } = yield* inspect(ctx, head, visible);
    if ((yield* read(entry)).revision !== before.revision) return yield* Effect.fail(new Error("Hints changed during planning"));
    for (const { n, confirmations, recent } of available(matching)) {
      const count = independent(n, confirmations);
      if (n.transient || count < STABLE) continue;
      const { symptom, when, files } = n;
      ranked.push({ identity: repo + key(n), hits: hits(n, query), count, recent, row: { repo, symptom, when, files, confirmations: count } });
    }
  }
  return textOf(select(ranked));
});

export const planningHints = (ctx) => Effect.map(
  step.try("planning-hints", { returns: S.String, retry: READ_RETRY }, candidates(ctx)),
  (result) => result.outcome === "done" ? result.value : "(none)",
);

const update = ({ run, setup }, name, notes, checked, reports, counts) => {
  const { at, head, policy, stamp, proofOf, matching, changed: invalidated } = checked;
  const here = { head, branch: head === setup.base ? setup.branch : "" };
  const added = [];
  const changed = new Map();
  const keys = new Set(matching.map(({ n }) => key(n)));
  // A withdrawal wins even when the same result also offers or confirms that hint.
  for (const r of reports.toSorted((a, b) => Number(b.kind === "withdraw") - Number(a.kind === "withdraw"))) {
    if (r.kind === "offer") {
      const { when, symptom, action, files, transient } = r;
      const proof = proofOf(files, r.evidence);
      if (!proof || !stamp(files) || keys.has(key(r))) continue;
      const source = `${run.id}/${name}/${r.index}@${head.slice(0, 12)}`;
      added.push({
        id: digest(source).slice(0, 16), source, ...here, when, symptom, action, files, transient, proof,
        policy, stamp: stamp(files), run: run.id, at, expires: at + (transient ? 6 : 48) * HOUR,
        confirmations: [], withdrawn: [],
      });
      keys.add(key(r));
    } else {
      // A coder can disprove a hint by changing its file. Restoring that file must not restore the hint.
      const candidates = r.kind === "withdraw" ? [...matching, ...invalidated] : matching;
      const view = candidates.find((v) => v.n.id === r.id && eligible(v, run));
      if (!view || changed.has(r.id)) continue;
      const { n, confirmations } = view;
      if (r.kind === "withdraw") {
        changed.set(n.id, { ...n, withdrawn: [...n.withdrawn, here] });
        counts.withdrawn++;
      } else {
        const proof = proofOf(n.files, r.evidence);
        if (!proof || proof === n.proof || n.confirmations.some((c) => c.proof === proof || c.run === run.id) ||
            n.confirmations.length >= LIMIT) continue;
        // The next session can corroborate a first report. Only another run earns a longer lifetime.
        if (n.run === run.id && (confirmations.length || n.source.startsWith(`${run.id}/${name}/`))) continue;
        const days = independent(n, confirmations) + 1 >= STABLE ? 30 : 7;
        const expires = n.transient || n.run === run.id ? view.expires : at + days * 24 * HOUR;
        const confirmation = { ...here, run: run.id, proof, at, expires };
        changed.set(n.id, { ...n, expires: Math.max(n.expires, expires), confirmations: [...n.confirmations, confirmation] });
        counts.confirmed++;
        if (n.run !== run.id) counts.reused++;
      }
    }
    counts.accepted++;
    counts.rejected--;
  }
  if (!counts.accepted) return notes;
  // At the limit an unconfirmed offer goes first, then the hint confirmed longest ago.
  const recent = (n) => n.confirmations.at(-1)?.at ?? n.at;
  const kept = [...added, ...changed.values(), ...notes.filter((n) => !changed.has(n.id))]
    .sort((a, b) => Number(unconfirmed(a)) - Number(unconfirmed(b)) || recent(b) - recent(a)).slice(0, LIMIT);
  const cut = added.filter((n) => !kept.includes(n)).length;
  counts.accepted -= cut;
  counts.rejected += cut;
  return kept;
};

const prepare = (ctx, name, observations, session) => Effect.gen(function* () {
  const counts = { proposed: observations.length, accepted: 0, rejected: observations.length, confirmed: 0, reused: 0, withdrawn: 0 };
  const reports = observations.slice(0, 3).flatMap((r, i) => valid(r, session)
    ? [{ ...r, index: i + 1, files: r.files && [...new Set(r.files)].sort() }] : []);
  if (!reports.length) return Effect.succeed(counts);
  const entry = book(ctx.input.project);
  const before = yield* read(entry);
  const targets = before.notes.filter((n) => reports.some((r) => r.kind === "offer" ? key(n) === key(r) : n.id === r.id));
  // Reuse only ancestry for this snapshot. Recheck the checkout and all mutable evidence.
  const head = yield* headOf(ctx, true);
  const visible = yield* scoped(ctx.setup, head, targets);
  const taken = yield* inspect(ctx, head, visible, reports);
  if ((yield* headOf(ctx, true)) !== head) return yield* Effect.fail(new Error("HEAD changed during hint lookup"));
  const checked = yield* inspect(ctx, head, visible, reports);
  const paths = [...targets, ...reports].flatMap((n) => n.files ?? []);
  if (checked.policy !== taken.policy || paths.some((f) => checked.stamp([f]) !== taken.stamp([f])))
    return yield* Effect.fail(new Error("The evidence changed during the lookup"));
  return Effect.gen(function* () {
    const current = yield* read(entry);
    if (current.revision !== before.revision) return { ...counts, conflict: 1 };
    const notes = update(ctx, name, current.notes, checked, reports, counts);
    if (notes !== current.notes) yield* replace(entry, notes);
    return counts;
  });
});

export const lessons = (ctx) => {
  let first = true;
  let session;
  const recall = (name, feedback = {}) => Effect.gen(function* () {
    if (first) yield* once(ctx.run, "expire-hints", Effect.succeed(sweep(ctx.input.project)));
    first = false;
    const result = yield* step.try(`hints-${name}`, { returns: Lookup, retry: READ_RETRY }, lookup(ctx, feedback));
    const hints = result.outcome === "done" ? result.value.hints : [];
    session = { name, ids: new Set(hints.map((h) => h.id)), fields: hints.flatMap((h) => [h.when, h.symptom, h.action, ...h.files]) };
    return textOf(hints);
  });
  // Corrections add evidence to the same thread. Only a fresh thread calls recall again.
  const recordBrief = (brief) => {
    session.fields.push(brief);
    return session.name;
  };
  const learn = (name, observations, lookup = name) => Effect.gen(function* () {
    if (!observations.length) return;
    // Check both the brief and the unescaped values of the JSON strings it displays.
    const seen = session?.name === lookup ? { ids: session.ids, shared: normalize(session.fields.join("\n")) } : null;
    yield* once(ctx.run, `lessons-${name}`, prepare(ctx, name, observations, seen));
  });
  return { recall, recordBrief, learn };
};
