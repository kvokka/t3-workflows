// Short-lived leads for the next session. A matching file or quotation says nothing about the truth of the advice.
import { createHash, randomUUID } from "node:crypto";
import { readFile, realpath, stat } from "node:fs/promises";
import { join } from "node:path";
import { rulesOf, rulesStamp } from "./epic-rules.mjs";
import { exec, git } from "./shell.mjs";
import { step } from "./step.mjs";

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
const book = (ctx) => T3.store.entry(prefix + digest(ctx.input.project), Book);
const read = (entry) => Effect.map(entry.get, (row) => Option.getOrNull(row) ?? { revision: "", notes: [] });
const replace = (entry, notes) => entry.set({ revision: randomUUID(), notes });

// The journal owns the counts. Bridge only the gap between a store commit and its acknowledgement.
// The loop writes serially, so only its last write can still be waiting for acknowledgement.
const receipt = (id) => T3.store.entry(`review-loop/receipt/${id}`, S.Struct({ name: S.String, counts: Counts }));
export const clearReceipt = (id) => receipt(id).delete;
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

const sweep = Effect.gen(function* () {
  const now = Date.now();
  let expiredUnused = 0;
  for (const { key, value } of yield* T3.store.entries(prefix, Book)) {
    const entry = T3.store.entry(key, Book);
    const notes = value.notes.filter((n) => n.expires > now);
    expiredUnused += value.notes.filter((n) => n.expires <= now && !n.confirmations.length && !n.withdrawn.length).length;
    if (!notes.length) yield* entry.delete;
    else if (notes.length !== value.notes.length) yield* replace(entry, notes);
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
  "engineering/system/rules.md", "engineering/system/rules/**",
  "engineering/decisions.md", ".pre-commit-config.yaml", ".codex/hooks.json", ".claude/settings.json", "t3.json",
].map((pattern) => `:(glob)${pattern}`);

// A base commit alone carries nothing to another branch. Later commits carry evidence and withdrawals
// only to their descendants. A clone missing a possible withdrawal must not revive the hint.
const scoped = (setup, head, notes) => Effect.gen(function* () {
  const commits = new Set(notes.flatMap((n) => [n, ...n.confirmations, ...n.withdrawn].map((o) => o.head)));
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
  const branch = (o) => !o.branch || o.branch === setup.branch;
  const here = (o) => branch(o) && ancestors.has(o.head);
  return notes.filter(here).map((n) => {
    const confirmations = n.confirmations.filter(here);
    const withdrawn = n.withdrawn.some((w) => branch(w) && (!known.has(w.head) || here(w)));
    const expires = Math.max(n.at + (n.transient ? 6 : 48) * HOUR, ...confirmations.map((c) => c.expires));
    return { n, confirmations, withdrawn, expires, recent: confirmations.at(-1)?.at ?? n.at };
  });
});

const inspect = ({ setup, input, answers, ci }, notes, reports) => Effect.gen(function* () {
  const cwd = setup.worktree;
  if ((yield* git(cwd, "rev-parse", "--abbrev-ref", "HEAD")) !== setup.branch)
    return yield* Effect.fail(new Error("The branch changed"));
  const common = (path) => git(path, "rev-parse", "--path-format=absolute", "--git-common-dir");
  if (cwd !== input.project && (yield* common(cwd)) !== (yield* common(input.project)))
    return yield* Effect.fail(new Error("The worktree belongs to another project"));
  const head = yield* git(cwd, "rev-parse", "HEAD");
  if (reports.length && (yield* git(cwd, "status", "--porcelain")))
    return yield* Effect.fail(new Error("The worktree has uncommitted changes"));
  const visible = yield* scoped(setup, head, notes);
  const files = [...new Set([...visible.map(({ n }) => n), ...reports].flatMap((n) => n.files ?? []))];
  const tracked = files.length ? (yield* git(cwd, "ls-files", "-z", "--", ...files.map((f) => `:(literal)${f}`))).split("\0") : [];
  const paths = (yield* git(cwd, "ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", ...rules))
    .split("\0").filter(Boolean).sort();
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
  const shared = input.epic?.rulesStamp;
  if (input.epic && rulesStamp(yield* rulesOf(input.epic.rulesRoot)) !== shared)
    return yield* Effect.fail(new Error("The shared rules changed during this wave"));
  const policy = digest(JSON.stringify([shared, answers, ci, paths.map((f) => [f, hashes.get(f).hash])]));
  const stamp = (files) => files.every((f) => hashes.get(f))
    ? digest(JSON.stringify(files.map((f) => [f, hashes.get(f).hash]))) : "";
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

const words = (s) => normalize(s).match(/[\p{L}\p{N}_./:-]+/gu)?.map((w) => w.replace(/[.:]+$/, "")) ?? [];
const generic = new Set("the and for that with from when this are use run code test tests fix files file task check".split(" "));
const hits = (n, query) => {
  const terms = words(`${n.symptom} ${n.when} ${n.action}`).filter((w) => w.length >= 3 && w.length <= 64 && !generic.has(w));
  return new Set([...terms, ...n.files.map(normalize)].filter((w) => query.has(w))).size;
};
const eligible = (v, run) => !v.withdrawn && (v.n.run === run.id || v.confirmations.length > 0);
const textOf = (hints) => hints.map((h) => JSON.stringify(h)).join("\n") || "(none)";
const lookup = (ctx) => Effect.gen(function* () {
  const none = { shown: 0, invalidated: 0, hints: [] };
  if (ctx.setup.branch === "HEAD") return none;
  const entry = book(ctx);
  const before = yield* read(entry);
  if (!before.notes.length) return none;
  const { matching, changed } = yield* inspect(ctx, before.notes, []);
  if ((yield* read(entry)).revision !== before.revision) return yield* Effect.fail(new Error("Hints changed during lookup"));
  const query = new Set(words(ctx.task));
  const relevant = (v) => eligible(v, ctx.run) && hits(v.n, query);
  const ranked = matching.filter((v) => eligible(v, ctx.run)).map((v) => ({ ...v, hits: hits(v.n, query) }))
    .filter((v) => v.hits).sort((a, b) => b.hits - a.hits || b.confirmations.length - a.confirmations.length || b.recent - a.recent);
  const hints = [];
  // Sibling branches can bring the same key together on a merge.
  const seen = new Set(matching.filter((v) => v.withdrawn).map((v) => key(v.n)));
  for (const { n } of ranked) {
    if (seen.has(key(n))) continue;
    seen.add(key(n));
    const { id, when, symptom, action, files, source } = n;
    const row = { id, when, symptom, action, files, source };
    if (textOf([...hints, row]).length <= 1400) hints.push(row);
    if (hints.length === 3) break;
  }
  return { shown: hints.length, invalidated: changed.filter(relevant).length, hints };
});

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
        const days = confirmations.some((c) => c.run !== n.run) ? 30 : 7;
        const expires = n.transient || n.run === run.id ? view.expires : at + days * 24 * HOUR;
        const confirmation = { ...here, run: run.id, proof, at, expires };
        changed.set(n.id, { ...n, expires: Math.max(n.expires, expires), confirmations: [...n.confirmations, confirmation] });
        counts.confirmed++;
      }
    }
    counts.accepted++;
    counts.rejected--;
  }
  if (!counts.accepted) return notes;
  return [...added, ...changed.values(), ...notes.filter((n) => !changed.has(n.id))].slice(0, LIMIT);
};

const prepare = (ctx, name, observations, session) => Effect.gen(function* () {
  const counts = { proposed: observations.length, accepted: 0, rejected: observations.length, confirmed: 0, withdrawn: 0 };
  const reports = observations.slice(0, 3).flatMap((r, i) => valid(r, session)
    ? [{ ...r, index: i + 1, files: r.files && [...new Set(r.files)].sort() }] : []);
  if (!reports.length || ctx.setup.branch === "HEAD") return Effect.succeed(counts);
  const entry = book(ctx);
  const before = yield* read(entry);
  const taken = yield* inspect(ctx, before.notes, reports);
  const checked = yield* inspect(ctx, before.notes, reports);
  const paths = [...before.notes, ...reports].flatMap((n) => n.files ?? []);
  if (checked.head !== taken.head || checked.policy !== taken.policy || paths.some((f) => checked.stamp([f]) !== taken.stamp([f])))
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
  const recall = (name) => Effect.gen(function* () {
    if (first) yield* once(ctx.run, "expire-hints", Effect.succeed(sweep));
    first = false;
    const result = yield* step.try(`hints-${name}`, { returns: Lookup }, lookup(ctx));
    const hints = result.outcome === "done" ? result.value.hints : [];
    session = { name, ids: new Set(hints.map((h) => h.id)), fields: hints.flatMap((h) => [h.when, h.symptom, h.action, ...h.files]) };
    return textOf(hints);
  });
  const learn = (name, observations, brief) => Effect.gen(function* () {
    if (!observations.length) return;
    // Check both the brief and the unescaped values of the JSON strings it displays.
    const seen = session?.name === name ? { ids: session.ids, shared: normalize([brief, ...session.fields].join("\n")) } : null;
    yield* once(ctx.run, `lessons-${name}`, prepare(ctx, name, observations, seen));
  });
  return { recall, learn };
};
