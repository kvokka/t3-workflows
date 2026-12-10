// The requests board of an epic: what the repositories of one epic ask of each other while they work, in T3's store.
//
// A request is declared state, not an event: every round a repository's coder returns the whole list of what it still
// needs from its neighbours, and a request it leaves out is withdrawn. So a later session cannot forget a request, and
// one that is no longer needed goes away by itself. The repository asked answers it (`done` or `refused`), and an answer
// stays. `seen` holds the answers a repository's coder was shown, so the epic knows who has yet to act on one.
const S = Schema;

// `id` is the asker's own short name for the request, kept while the request is kept.
export const Requests = S.Array(S.Struct({ id: S.String, to: S.String, need: S.String, why: S.String }));
export const Answers = S.Array(
  S.Struct({ from: S.String, id: S.String, status: S.Literals(["done", "refused"]), note: S.String }),
);
const Answered = S.NullOr(S.Struct({ status: S.String, note: S.String }));
export const Board = S.Array(
  S.Struct({ from: S.String, id: S.String, to: S.String, need: S.String, why: S.String, answer: Answered, seen: S.Boolean }),
);

const key = (epic, kind, repo = "") => `epic/${epic}/${kind}/${repo}`;
const repoOf = (row) => row.key.slice(row.key.lastIndexOf("/") + 1);

// Inside a step: every request of the epic, with its answer and whether the asker was shown it.
export const board = (epic) =>
  Effect.gen(function* () {
    const requests = yield* T3.store.entries(key(epic, "requests"), Requests);
    const answers = yield* T3.store.entries(key(epic, "answers"), Answers);
    const seen = yield* T3.store.entries(key(epic, "seen"), S.Array(S.String));
    const shown = Object.fromEntries(seen.map((row) => [repoOf(row), row.value]));
    return requests.flatMap((row) =>
      row.value.map((q) => {
        const from = repoOf(row);
        const given = answers.find((a) => repoOf(a) === q.to)?.value.find((a) => a.from === from && a.id === q.id);
        return {
          from,
          ...q,
          answer: given ? { status: given.status, note: given.note } : null,
          seen: Boolean(given) && (shown[from] ?? []).includes(`${q.to}/${q.id}/${given.status}`),
        };
      }),
    );
  });

// Inside a step of `repo`'s loop: the board, and in a line what it holds for `repo`, for whoever follows the run.
export const Seen = S.Struct({ said: S.String, rows: Board });
export const seenBy = (epic, repo) =>
  Effect.map(board(epic), (rows) => ({
    said:
      rows.length === 0
        ? "the board of the epic is empty"
        : `${rows.length} on the board; to \`${repo}\`, unanswered: ${unanswered(rows, repo).length}; ` +
          `of \`${repo}\`, answered and not yet shown: ${unseen(rows, repo).length}`,
    rows,
  }));

// Inside a step: a repository's coder was shown `rows` of the board (its own answered requests).
export const markSeen = (epic, repo, rows) =>
  T3.store.entry(key(epic, "seen", repo), S.Array(S.String)).update((current) => [
    ...new Set([
      ...(Option.isSome(current) ? current.value : []),
      ...rows.filter((q) => q.from === repo && q.answer).map((q) => `${q.to}/${q.id}/${q.answer.status}`),
    ]),
  ]);

// Inside a step: what a repository's coder returned. Its requests replace its list; its answers join the earlier ones.
export const declare = (epic, repo, requests, answers) =>
  T3.store.transaction(
    Effect.gen(function* () {
      yield* T3.store.entry(key(epic, "requests", repo), Requests).set(requests);
      yield* T3.store.entry(key(epic, "answers", repo), Answers).update((current) => [
        ...(Option.isSome(current) ? current.value : []).filter((old) => !answers.some((a) => a.from === old.from && a.id === old.id)),
        ...answers,
      ]);
    }),
  );

export const unanswered = (rows, repo) => rows.filter((q) => q.to === repo && !q.answer);
export const unseen = (rows, repo) => rows.filter((q) => q.from === repo && q.answer && !q.seen);

const line = (q) => `\`${q.id}\`: ${q.need} (why: ${q.why})`;
const answered = (q) => (q.answer ? `${q.answer.status}: ${q.answer.note}` : "no answer yet");
// What a repository's coder declared, for whoever follows the run.
export const declaredText = (requests, answers) =>
  [
    ...requests.map((q) => `- asks \`${q.to}\` ${line(q)}`),
    ...answers.map((a) => `- answers \`${a.from}\`'s \`${a.id}\`, ${a.status}: ${a.note}`),
  ].join("\n") || "no request and no answer";
// What a session of `repo` is told of the board.
export const boardText = (rows, repo) => ({
  incoming:
    rows
      .filter((q) => q.to === repo)
      .map((q) => `- from \`${q.from}\`, ${line(q)}. Your repository's answer: ${answered(q)}`)
      .join("\n") || "(none)",
  outgoing:
    rows
      .filter((q) => q.from === repo)
      .map((q) => `- to \`${q.to}\`, ${line(q)}. Its answer: ${answered(q)}`)
      .join("\n") || "(none)",
});
