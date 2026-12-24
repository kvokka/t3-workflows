// One atomic snapshot per epic. A revision identifies the request and answer a coder actually saw,
// even if a neighbour withdrew and reopened an identical request while the coder worked.
import { randomUUID } from "node:crypto";
import { bullets } from "../sessions/prompts.mjs";

const S = Schema;

export const Gaps = S.Array(S.Struct({ id: S.String, to: S.String, need: S.String }));
export const Resolved = S.Array(S.Struct({ id: S.String, reason: S.String }));

// `id` is the asker's own short name for the request, kept while the request is kept.
export const Requests = S.Array(S.Struct({ id: S.String, to: S.String, need: S.String, why: S.String }));
export const Answers = S.Array(
  S.Struct({ from: S.String, id: S.String, status: S.Literals(["done", "refused"]), note: S.String }),
);
// The asker names a request once across all neighbours. Different askers can use the same id.
export const validDeclaration = ({ repo, working, gaps = [] }, shown, { requests, answers = [], resolved = [] }) => {
  const ids = new Set();
  for (const { id, to, need, why } of requests) {
    if (!id || id.trim() !== id || ids.has(id)) return "Use a unique, nonempty request id without surrounding spaces.";
    if (to === repo || !working.includes(to)) return "Address each request to another repository with a task in this epic.";
    if (!need.trim() || !why.trim()) return "Give every request a nonblank need and why.";
    ids.add(id);
  }
  const closed = new Set();
  for (const { id, reason } of resolved) {
    if (closed.has(id) || ids.has(id) || !gaps.some((gap) => gap.id === id) || !reason.trim())
      return "Explain each resolved seam gap once by its shown id, without requesting it.";
    closed.add(id);
  }
  for (const gap of gaps) {
    if (!closed.has(gap.id) && !requests.some((q) => q.id === gap.id && q.to === gap.to))
      return `Request ${gap.id} from ${gap.to} with need and why, or explain why it is resolved.`;
  }
  const answered = new Set();
  for (const { from, id, note } of answers) {
    const request = shown.find((q) => q.from === from && q.id === id && q.to === repo);
    if (!request || answered.has(request)) return "Answer only requests shown to you, once per (from, id).";
    if (!note.trim()) return "Give every answer a nonblank note.";
    answered.add(request);
  }
  return true;
};

const Answered = S.NullOr(S.Struct({ status: S.String, note: S.String }));
export const Board = S.Array(
  S.Struct({ from: S.String, id: S.String, to: S.String, need: S.String, why: S.String, revision: S.String, answer: Answered, seen: S.Boolean }),
);

const entry = (epic) => T3.store.entry(`epic/${epic}/board`, Board);
const rowsOf = (saved) => Option.getOrNull(saved) ?? [];
export const board = (epic) => Effect.map(entry(epic).get, rowsOf);

// Journal only the requests this repository can act on.
export const Seen = S.Struct({ said: S.String, rows: Board });
export const seenBy = (epic, repo) =>
  Effect.map(board(epic), (rows) => ({
    said:
      rows.length === 0
        ? "the board of the epic is empty"
        : `${rows.length} on the board; to \`${repo}\`, unanswered: ${unanswered(rows, repo).length}; ` +
          `of \`${repo}\`, answered and not yet shown: ${unseen(rows, repo).length}`,
    rows: rows.filter((q) => q.from === repo || q.to === repo),
  }));

// Merge into the current board. Never copy answers or receipts back from the coder's snapshot.
export const declare = (epic, repo, requests, answers, shown) =>
  T3.store.transaction(Effect.gen(function* () {
    const store = entry(epic);
    const current = rowsOf(yield* store.get);
    const revisions = new Set(shown.map((q) => q.revision));
    const fresh = new Map(requests.map((q) => [q.id, q]));
    const next = [];
    for (const q of current) {
      const saw = revisions.has(q.revision);
      if (q.from === repo) {
        // The asker's id and the recipient identify a request. It keeps the wording its answerer saw:
        // each session of the asker words the same need anew.
        if (fresh.get(q.id)?.to !== q.to) continue;
        fresh.delete(q.id);
        next.push(q.answer && saw && !q.seen ? { ...q, seen: true } : q);
      } else {
        const a = q.to === repo && saw && answers.find((a) => a.from === q.from && a.id === q.id);
        if (!a || (q.answer?.status === a.status && q.answer.note === a.note)) next.push(q);
        else next.push({ ...q, revision: randomUUID(), answer: { status: a.status, note: a.note }, seen: false });
      }
    }
    for (const request of fresh.values())
      next.push({ from: repo, ...request, revision: randomUUID(), answer: null, seen: false });
    if (next.length !== current.length || next.some((q, i) => q !== current[i])) yield* store.set(next);
  }));

export const unanswered = (rows, repo) => rows.filter((q) => q.to === repo && !q.answer);
export const unseen = (rows, repo) => rows.filter((q) => q.from === repo && q.answer && !q.seen);

const line = (q) => `\`${q.id}\`: ${q.need} (why: ${q.why})`;
const answered = (q) => (q.answer ? `${q.answer.status}: ${q.answer.note}` : "no answer yet");
// What a repository's coder declared, for whoever follows the run.
export const declaredText = (requests, answers) =>
  bullets([
    ...requests.map((q) => `asks \`${q.to}\` ${line(q)}`),
    ...answers.map((a) => `answers \`${a.from}\`'s \`${a.id}\`, ${a.status}: ${a.note}`),
  ]) || "no request and no answer";
// What a session of `repo` is told of the board.
export const boardText = (rows, repo) => ({
  incoming: bullets(rows.filter((q) => q.to === repo).map((q) => `from \`${q.from}\`, ${line(q)}. Your repository's answer: ${answered(q)}`)) || "(none)",
  outgoing: bullets(rows.filter((q) => q.from === repo).map((q) => `to \`${q.to}\`, ${line(q)}. Its answer: ${answered(q)}`)) || "(none)",
});
