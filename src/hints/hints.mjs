// Short-lived leads for the next session. A matching file or quotation says nothing about the truth of the advice.
import { createHash, randomUUID } from "node:crypto";
import { readdir, readFile, realpath, stat } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { FAULT_LINE, RESULT_HEADING } from "../ci/ci.mjs";
import { exec } from "../engine/exec.mjs";
import { READ_RETRY, step, tryPromise } from "../engine/step.mjs";
import { optional } from "../git/read.mjs";
import { git, tree, uncommitted } from "../git/tree.mjs";
import { sharedLaws } from "../project/principles.mjs";
import { gateIn } from "../project/scripts.mjs";

const S = Schema;
const HOUR = 3600000;
const LIMIT = 48;
const origin = { head: S.String, branch: S.String };
const hint = { id: S.String, when: S.String, symptom: S.String, action: S.String, files: S.Array(S.String), source: S.String };
const Note = S.Struct({
  ...hint, ...origin, policy: S.String, stamp: S.String, run: S.String, proof: S.String,
  at: S.Number, transient: S.Boolean, expires: S.Number,
  confirmations: S.Array(S.Struct({ ...origin, run: S.String, proof: S.String, at: S.Number })),
  withdrawn: S.Array(S.Struct(origin)),
});
const Book = S.Struct({ revision: S.String, notes: S.Array(Note) });
// `laws`: a digest of the platform's laws at that moment, which the plugin keeps for the whole session. Null where nobody could read them.
const Lookup = S.Struct({ shown: S.Number, invalidated: S.Number, hints: S.Array(S.Struct(hint)), laws: S.optional(S.NullOr(S.String)) });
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
const LOOKS = 5; // those after the first one
const receipt = (id) => T3.store.entry(`review-loop/receipt/${id}`, S.Struct({ name: S.String, counts: Counts }));
// The owner's decision: an offer outlives its run, or the memory between runs would wait for a rare confirmation.
export const finishHints = (id) => receipt(id).delete;
const once = (run, name, prepare) => step.try(name, { returns: Counts }, Effect.gen(function* () {
  const last = receipt(run.id);
  const previous = Option.getOrNull(yield* last.get);
  if (previous?.name === name) return previous.counts;
  // Another loop can write between the look and the write. The look then comes again, since a withdrawal has to win in either order.
  for (let more = LOOKS; ; more--) {
    const write = yield* prepare;
    const counts = yield* T3.store.transaction(Effect.gen(function* () {
      const current = Option.getOrNull(yield* last.get);
      if (current?.name === name) return current.counts;
      const counts = yield* write;
      if (!counts.conflict || !more) yield* last.set({ name, counts });
      return counts;
    }));
    if (!counts.conflict || !more) return counts;
  }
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

// Read only regular files under the worktree. Only the hash of a matching line goes into the store. A rules file can be
// `linked` to another file of the checkout, as CLAUDE.md often is to AGENTS.md.
const fingerprint = async (root, name, evidence, linked, since = Infinity) => {
  const file = join(root, name);
  try {
    const path = await realpath(file);
    if (path !== file && !(linked && path.startsWith(root + sep))) return null;
    const info = await stat(file);
    if (!info.isFile() || info.size > 2 ** 22) return null;
    if (info.ctimeMs > since) throw new Error(`${file} changed during the lookup`);
    const data = await readFile(file);
    const proofs = new Set();
    if (evidence.size && !data.includes(0)) {
      for (const row of data.toString().split("\n")) {
        const text = row.trim();
        if (text.length >= 12 && evidence.has(text)) proofs.add(text);
      }
    }
    // Git tracks whether a program can start the file, and a hint can be about that.
    return { hash: digest(data) + (info.mode & 0o100 ? "x" : ""), proofs };
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
};
// What binds every session in the project: its agent maps, its laws and presets, and what its hooks and CI run. A change
// to one of these files ends the hints made under it.
const POLICY = [
  "**/AGENTS.md", "**/AGENTS.override.md", "**/CLAUDE.md", ".claude/rules/**", "CONTRIBUTING.md", "engineering/laws/**",
  "engineering/presets.toml", "engineering/platform-presets.toml", ".engineering-principles.toml",
  "hk.pkl", ".config/hk.pkl", ".pre-commit-config.yaml", "prek.toml", ".husky/**", ".codex/hooks.json", ".claude/settings.json", "t3.json", "mise.toml", "tasks.toml",
].map((pattern) => `:(glob)${pattern}`);
// `paths` of the checkout, and `hooks`: a digest of the Git hooks that run there. Git can ignore their folder, or have it outside.
const policyFiles = (cwd) => Effect.gen(function* () {
  // The project can keep its Git hooks in a folder of any name.
  const folder = (yield* git(cwd, "rev-parse", "--path-format=absolute", "--git-path", "hooks")).trim();
  const within = relative(cwd, folder);
  const { stdout: set } = yield* exec("git", ["config", "--get-regexp", "^hook\\."], cwd);
  const list = yield* git(cwd, "ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", ...POLICY, ...(within && !within.startsWith("..") ? [`:(top,literal)${within}`] : []));
  const hooks = yield* tryPromise(async () => {
    const found = set ? [set] : [];
    for (const name of ((await readdir(folder).catch(optional)) ?? []).sort()) {
      // The folder can have other files, such as the log of a hook, and can also be the root of the checkout.
      const hook = /^(?:(?:pre|post)-[a-z-]+|(?:prepare-)?commit-msg|applypatch-msg|reference-transaction)$/.test(name);
      if (name.endsWith(".sample") || (!within && !hook)) continue;
      const at = join(folder, name), info = await stat(at).catch(optional); // a link can lead nowhere
      if (info && (hook || info.mode & 0o111)) found.push([name, info.mode, info.isFile() && info.size <= 2 ** 22 ? digest(await readFile(at)) : null]);
    }
    return digest(JSON.stringify(found));
  });
  return { paths: [...new Set(list.split("\0").filter(Boolean))].sort(), hooks };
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
    const expires = expiryOf(n, confirmations);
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
    (yield* git(cwd, "rev-parse", "HEAD", "--symbolic-full-name", "HEAD")).replace(/^HEAD$/m, "(detached)").replace("\nrefs/heads/", "\n").split("\n");
  if (branch === "(detached)" || branch !== setup.branch)
    return yield* Effect.fail(new Error("The branch changed"));
  if (state?.dirty) return yield* Effect.fail(new Error("The worktree has uncommitted changes"));
  return head;
});

const orNone = (read) => Effect.catch(tryPromise(read), (cause) => cause.differs ? Effect.fail(cause) : Effect.succeed(null));
const lawsFor = (input, head) => Effect.map(orNone(() => sharedLaws(input.project, head, input.parent?.epic?.platform)), (laws) => laws === null ? null : digest(laws));
const inspect = ({ setup, input }, head, visible, reports = [], since) => Effect.gen(function* () {
  const cwd = setup.worktree;
  const files = [...new Set([...visible.map(({ n }) => n), ...reports].flatMap((n) => n.files ?? []))];
  const tracked = files.length ? (yield* git(cwd, "ls-files", "-z", "--", ...files.map((f) => `:(literal)${f}`))).split("\0") : [];
  const { paths, hooks } = yield* policyFiles(cwd);
  const evidence = new Set(reports.map((r) => r.evidence.trim()));
  const hashes = yield* tryPromise(async () => {
    const root = await realpath(cwd);
    const map = new Map();
    for (const name of new Set([...paths, ...files.filter((f) => tracked.includes(f))]))
      map.set(name, await fingerprint(root, name, evidence, paths.includes(name), since));
    return map;
  });
  if (paths.some((f) => !hashes.get(f))) return yield* Effect.fail(new Error("A rules file could not be fingerprinted"));
  // A member of a platform works under its laws too: in an epic those of the epic's branch.
  const laws = yield* lawsFor(input, head);
  const ci = input.ci ?? (yield* orNone(() => gateIn(cwd, head, true)));
  // Where nobody can read one of these, no hint holds and nobody can offer one. Somebody can still withdraw one.
  const known = laws !== null && ci !== null;
  // Only what binds every run of the project. A run's own answers and handoff would end the hint with the run.
  const policy = digest(JSON.stringify([laws, ci, paths.map((f) => [f, hashes.get(f).hash]), ...(hooks ? [hooks] : [])]));
  const stamp = (files) => files.every((f) => hashes.get(f))
    ? digest(JSON.stringify(files.map((f) => [f, hashes.get(f).hash]))) : "";
  if ((yield* git(cwd, "rev-parse", "HEAD")) !== head)
    return yield* Effect.fail(new Error("HEAD changed during hint lookup"));
  const at = Date.now();
  const live = visible.filter((v) => v.expires > at), applicable = live.filter(({ n }) => n.policy === policy);
  const proofOf = (files, text) => {
    const proof = digest(normalize(text));
    return files.some((f) => hashes.get(f)?.proofs.has(text.trim())) ? proof : null;
  };
  return {
    head, at, policy, stamp, proofOf,
    matching: applicable.filter(({ n }) => n.stamp === stamp(n.files)),
    changed: applicable.filter(({ n, withdrawn }) => !withdrawn && n.stamp !== stamp(n.files)),
    // Those made under other rules of the project. A change of the rules can come in the session that withdraws one.
    outdated: live.filter((v) => !v.withdrawn && !applicable.includes(v)),
    known, laws,
    withdrawn: live.filter(({ withdrawn }) => withdrawn),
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
const NO_HINTS = "(none)";
const textOf = (hints) => hints.map((h) => JSON.stringify(h)).join("\n") || NO_HINTS;
const rowsIn = (text) => text === NO_HINTS ? [] : text.split("\n").map((row) => JSON.parse(row));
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

// Sibling branches can bring the same key together on a merge. A withdrawal counts for each offer of that hint, also for one from another state of its files or
// of the rules.
const available = ({ matching, withdrawn }) => {
  const gone = new Set(withdrawn.map((v) => key(v.n)));
  return matching.filter((v) => !gone.has(key(v.n)));
};

// A withdrawal for the same key can suppress a better match with a different action.
const relevant = (notes, include) => {
  const keys = new Set(notes.filter(include).map(key));
  return notes.filter((n) => keys.has(key(n)));
};

// Keep the query local to the journalled lookup. Never store diagnostics, search terms or the list of changed paths. `at`: the worktree as the
// run left it.
const lookup = (ctx, { error = "", blocking = [] }, at, since) => Effect.gen(function* () {
  const { head } = at;
  const none = { shown: 0, invalidated: 0, hints: [], laws: yield* lawsFor(ctx.input, head) };
  const entry = book(ctx.setup.project);
  const before = yield* read(entry);
  if (!before.notes.length) return none;
  const { worktree, base } = ctx.setup;
  yield* headOf(ctx);
  const query = new Set(words(ctx.task));
  const lines = error.split("\n").filter((line) => line.trim() && line !== RESULT_HEADING);
  const errors = lines.filter((line) => FAULT_LINE.test(line));
  for (const line of [...(errors.length ? errors.slice(-6) : lines.slice(-4)), ...blocking.slice(0, 8)])
    for (const word of words(line.slice(0, 320))) query.add(word);
  const committed = yield* git(worktree, "diff", "--name-only", "--no-renames", "--ignore-submodules=none", "-z", base, head, "--");
  for (const path of [...committed.split("\0").filter(Boolean), ...uncommitted(at)]) {
    query.add(normalize(path));
    for (const w of words(path)) query.add(w);
  }
  const notes = relevant(before.notes, (n) => hits(n, query));
  if (!notes.length) return none;
  const visible = yield* scoped(ctx.setup, head, notes);
  const found = yield* inspect(ctx, head, visible, [], since);
  if ((yield* read(entry)).revision !== before.revision)
    return yield* Effect.fail(new Error("Hints changed during lookup"));
  const ranked = available(found).map(({ n, confirmations, recent }) => {
    const { id, when, symptom, action, files, source } = n;
    return { identity: key(n), hits: hits(n, query), count: confirmations.length, recent, row: { id, when, symptom, action, files, source } };
  });
  const hints = select(ranked.filter((r) => r.hits));
  const invalidated = found.changed.filter((v) => hits(v.n, query)).length;
  return { shown: hints.length, invalidated, hints, laws: found.laws };
});

// The hints `text` in a brief, for `attempt` (sessions/brief.mjs): `now(at, since)` gives those that still hold. A session goes without hints where
// nobody can tell. Undefined without any.
const leadOf = (text, now) => {
  const block = (hints) => `<hints>\n${hints}\n</hints>`; // as in the prompts
  return text === NO_HINTS ? undefined
    : { what: "hints", text: block(text), now: (at, since) => Effect.map(Effect.catch(now(at, since), () => Effect.succeed(NO_HINTS)), block) };
};
// Those of these notes that still hold at the commit `head`. A session can wait after the lookup, while a hint ends or somebody withdraws it.
const holding = (ctx, head, since, include) => Effect.gen(function* () {
  const { notes } = yield* read(book(ctx.setup.project));
  const some = relevant(notes, include);
  if (!some.length) return [];
  yield* headOf(ctx);
  const visible = yield* scoped(ctx.setup, head, some);
  return available(yield* inspect(ctx, head, visible, [], since));
});

// The same threshold as the longest lifetime. The original run cannot corroborate itself for planning.
const STABLE = 2;
const independent = (n, confirmations) => new Set(confirmations.filter((c) => c.run !== n.run).map((c) => c.run)).size;
// Until when a hint lasts with these confirmations. Two branches can each have one, and only their merge has both.
const expiryOf = (n, confirmations) => Math.max(n.at + (n.transient ? 6 : 48) * HOUR, ...(n.transient ? [] : confirmations.map(({ at }) =>
  at + (independent(n, confirmations.filter((c) => c.at <= at)) >= STABLE ? 30 : 7) * 24 * HOUR)));
const lasting = (n) => !n.transient && independent(n, n.confirmations) >= STABLE;
const realOf = (one) => Effect.map(tryPromise(() => realpath(one.project)), (project) => ({ ...one, project }));
const contextOf = ({ branch, platform }, { project, worktree }) => ({ setup: { project, worktree, branch }, input: { project, parent: platform && { epic: { platform } } } });
const candidates = ({ projects, task, ...planned }, since) => Effect.gen(function* () {
  const ranked = [];
  const query = new Set(words(task));
  for (const known of projects) {
    const one = yield* realOf(known);
    const { repo, head } = one;
    const entry = book(one.project);
    const before = yield* read(entry);
    const notes = relevant(before.notes, lasting);
    if (!notes.length) continue;
    const ctx = contextOf(planned, one);
    yield* headOf(ctx);
    const visible = yield* scoped(ctx.setup, head, notes);
    const found = yield* inspect(ctx, head, visible, [], since);
    if ((yield* read(entry)).revision !== before.revision) return yield* Effect.fail(new Error("Hints changed during planning"));
    for (const { n, confirmations, recent } of available(found)) {
      const count = independent(n, confirmations);
      if (n.transient || count < STABLE) continue;
      const { symptom, when, files } = n;
      ranked.push({ identity: repo + key(n), hits: hits(n, query), count, recent, row: { repo, symptom, when, files, confirmations: count } });
    }
  }
  return textOf(select(ranked));
});

// The hints for the brief of an architect: `text`, and `lead` for its sessions (`leadOf`). `projects`: each with its worktree and the commit there, `head`. `watched(read)`: the lookup `read(at, since)`, with a look at
// the worktrees before and after it (`lookingAt`). A person can change one meanwhile, and the step would keep the hints for their files.
export const planningHints = (planned, watched) => Effect.gen(function* () {
  const found = yield* step.try("planning-hints", { returns: S.String, retry: READ_RETRY, asks: true }, watched((_, since) => candidates(planned, since)));
  const text = found.outcome === "done" ? found.value : NO_HINTS;
  const now = (at, since) => Effect.gen(function* () {
    const rows = rowsIn(text), kept = new Map();
    for (const one of planned.projects) {
      const shown = new Set(rows.filter(({ repo }) => repo === one.repo).map(key));
      if (!shown.size) continue;
      const head = one.worktree === at.worktree ? at.head : one.head;
      // Another offer of the same hint has confirmations of its own.
      for (const { n, confirmations } of yield* holding(contextOf(planned, yield* realOf(one)), head, since, (n) => lasting(n) && shown.has(key(n)))) {
        const count = independent(n, confirmations), of = one.repo + key(n);
        if (lasting(n) && count >= STABLE) kept.set(of, Math.max(count, kept.get(of) ?? 0));
      }
    }
    return textOf(rows.filter((row) => kept.has(row.repo + key(row))).map((row) => ({ ...row, confirmations: kept.get(row.repo + key(row)) })));
  });
  return { text, lead: leadOf(text, now) };
});

const update = ({ run, setup }, name, notes, checked, reports, counts, began) => {
  const { at, head, policy, stamp, proofOf, matching, changed: invalidated, outdated, withdrawn } = checked;
  const here = { head, branch: head === setup.base ? setup.branch : "" };
  const added = [];
  const changed = new Map();
  // Nobody offers a withdrawn hint again until that expires, whatever became of its files.
  const keys = new Set([...matching, ...withdrawn].map(({ n }) => key(n)));
  // A withdrawal wins even when the same result also offers or confirms that hint.
  for (const r of reports.toSorted((a, b) => Number(b.kind === "withdraw") - Number(a.kind === "withdraw"))) {
    if (r.kind === "offer") {
      const { when, symptom, action, files, transient } = r;
      const proof = proofOf(files, r.evidence);
      // The session worked under the laws of its start.
      if (!proof || !stamp(files) || keys.has(key(r)) || !checked.known || (began !== undefined && began !== checked.laws)) continue;
      const source = `${run.id}/${name}/${r.index}@${head.slice(0, 12)}`;
      added.push({
        id: digest(source).slice(0, 16), source, ...here, when, symptom, action, files, transient, proof,
        policy, stamp: stamp(files), run: run.id, at, expires: at + (transient ? 6 : 48) * HOUR,
        confirmations: [], withdrawn: [],
      });
      keys.add(key(r));
    } else {
      // A coder can disprove a hint by changing its file. Restoring that file must not restore the hint.
      const candidates = r.kind === "withdraw" ? [...matching, ...invalidated, ...outdated] : matching;
      const view = candidates.find((v) => v.n.id === r.id && !v.withdrawn);
      if (!view || changed.has(r.id)) continue;
      const { n, confirmations } = view;
      if (r.kind === "withdraw") {
        // An older copy can outlive this one.
        for (const { n: copy } of candidates.filter((v) => !v.withdrawn && key(v.n) === key(n))) changed.set(copy.id, { ...copy, withdrawn: [...copy.withdrawn, here] });
        keys.add(key(n));
        counts.withdrawn++;
      } else {
        const proof = proofOf(n.files, r.evidence);
        if (!proof || proof === n.proof || n.confirmations.some((c) => c.proof === proof || c.run === run.id) ||
            n.confirmations.length >= LIMIT) continue;
        // The next session of its run can corroborate a first report, once. The owner's decision: that earns the
        // same week as another run's word, so a hint a run found true is there for the runs after it.
        if (n.run === run.id && (confirmations.length || n.source.startsWith(`${run.id}/${name}/`))) continue;
        const all = [...n.confirmations, { ...here, run: run.id, proof, at }];
        changed.set(n.id, { ...n, expires: expiryOf(n, all), confirmations: all });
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

const prepare = (ctx, name, observations, session, commit) => Effect.gen(function* () {
  const counts = { proposed: observations.length, accepted: 0, rejected: observations.length, confirmed: 0, reused: 0, withdrawn: 0 };
  const reports = observations.slice(0, 3).flatMap((r, i) => valid(r, session)
    ? [{ ...r, index: i + 1, files: r.files && [...new Set(r.files)].sort() }] : []);
  if (!reports.length) return Effect.succeed(counts);
  const entry = book(ctx.setup.project);
  const before = yield* read(entry);
  const about = new Set(reports.map((r) => r.kind === "offer" ? key(r) : before.notes.filter((n) => n.id === r.id).map(key)[0]));
  const targets = before.notes.filter((n) => about.has(key(n)));
  // Reuse only ancestry for this snapshot. Recheck the checkout and all mutable evidence.
  const head = yield* headOf(ctx, true);
  if (head !== commit) return yield* Effect.fail(new Error(`HEAD moved from ${commit}, which the session saw, to ${head}`));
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
    const notes = update(ctx, name, current.notes, checked, reports, counts, session?.laws);
    if (notes !== current.notes) yield* replace(entry, notes);
    return counts;
  });
});

export const hintsOf = (ctx) => {
  let first = true;
  let session;
  // As `planningHints`, with that `watched`.
  const recall = (name, feedback = {}, watched = (read) => Effect.flatMap(tree(ctx.setup.worktree), read)) => Effect.gen(function* () {
    if (first) yield* once(ctx.run, "expire-hints", Effect.succeed(sweep(ctx.setup.project)));
    first = false;
    const result = yield* step.try(`hints-${name}`, { returns: Lookup, retry: READ_RETRY, asks: true }, watched((at, since) => lookup(ctx, feedback, at, since)));
    const hints = result.outcome === "done" ? result.value.hints : [];
    const ids = new Set(hints.map((h) => h.id));
    session = { name, ids, laws: result.value?.laws ?? null, fields: hints.flatMap((h) => [h.when, h.symptom, h.action, ...h.files]) };
    const now = (at, since) => Effect.map(holding(ctx, at.head, since, (n) => ids.has(n.id)), (views) => {
      const kept = new Set(views.map(({ n }) => n.id));
      return textOf(hints.filter(({ id }) => kept.has(id)));
    });
    return { text: textOf(hints), lead: leadOf(textOf(hints), now) };
  });
  // Corrections add evidence to the same thread. Only a fresh thread calls recall again.
  const recordBrief = (brief) => {
    session.fields.push(brief);
    return session.name;
  };
  // `commit`: what the session reviewed or left. Somebody can have moved the branch since then, and a hint of that session holds from there on.
  const learn = (name, observations, commit, lookup = name) => Effect.gen(function* () {
    if (!observations.length) return;
    // Check both the brief and the unescaped values of the JSON strings it displays.
    const seen = session?.name === lookup ? { ids: session.ids, laws: session.laws, shared: normalize(session.fields.join("\n")) } : null;
    yield* once(ctx.run, `lessons-${name}`, prepare(ctx, name, observations, seen, commit));
  });
  return { recall, recordBrief, learn };
};
