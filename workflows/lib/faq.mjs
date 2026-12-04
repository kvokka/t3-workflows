// The traps of a repository: what tripped a session there and would trip one on another task. A session reports its
// traps in its result (`til`), and no session is shown a report. At the start of each run on the repository a judge
// sorts the new reports into the facts kept here, and the workflow counts. A fact that runs reported often enough,
// none of them shown it, becomes a line of the FAQ, which every session gets. A line is retired after a while on
// purpose: only a session that falls into the trap again shows that the line is still needed, and it then returns
// for twice as long. The clock is the runs on the repository: a silent run is what ages a fact.
// All of it is in T3's store: a lost count costs only the time to count again.
// Files of lib/ are no workflow definitions (T3 loads only the top-level files of ~/.t3/workflows): a workflow
// imports what it uses. T3 reads an imported file once: a change here needs a restart of the server.
const S = Schema;

// What a trap cost the session that reports it; the workflow's prompt says what each means.
const COSTS = ["seconds", "minutes", "round"];
const POINTS = { seconds: 1, minutes: 2, round: 4 }; // what a run's report adds to a fact
const ENTER = 8; // the points of a line of the FAQ: more than any one run gives
const LIFE = { seconds: 5, minutes: 10, round: 20 }; // the runs a line stays before it is retired: a cheap trap is tested often
const WAIT = 20; // the runs a fact waits for its next report before it is forgotten
const LINES = 10; // the lines of the FAQ a session gets

// The field of a session's result.
export const Til = S.Array(S.Struct({ fact: S.String, cost: S.Literals(COSTS) }));
// `candidate`: reported, short of ENTER; `shown`: a line of the FAQ; `retired`: left the FAQ, kept to be recognised.
// `at`: the run of its last report (a candidate) or of its last change of state. `life`: the runs it stays shown.
const Fact = S.Struct({
  id: S.Number,
  text: S.String,
  state: S.Literals(["candidate", "shown", "retired"]),
  cost: S.Literals(COSTS),
  points: S.Number,
  at: S.Number,
  life: S.Number,
});
const Ledger = S.Struct({ clock: S.Number, next: S.Number, facts: S.Array(Fact) });
// The reports no judge has sorted yet, each with the run that gave it, and the facts they are sorted into.
export const Pending = S.Struct({
  keys: S.Array(S.String),
  reports: S.Array(S.Struct({ run: S.String, fact: S.String, cost: S.Literals(COSTS) })),
  facts: S.Array(S.Struct({ id: S.Number, text: S.String })),
});
// The judge's result: each fact the reports state, with the numbers (from 1) of the reports that state it.
export const Sorted = S.Struct({
  facts: S.Array(
    S.Struct({ id: S.Number, reports: S.Array(S.Number), relation: S.Literals(["same", "refines", "contradicts"]), text: S.String }),
  ),
});

const inbox = (project) => `repo-til/${project}/`;
const ledgerOf = (project) => T3.store.entry(`repo-faq/${project}`, Ledger);
const kept = (read) => (Option.isSome(read) ? read.value : { clock: 0, next: 1, facts: [] });
const dearer = (a, b) => (POINTS[a] >= POINTS[b] ? a : b);

// One run of the clock: the sorted reports are counted, then every fact ages. `sorted` is null when no judge sorted
// the reports.
export const settle = (ledger, reports, sorted) => {
  const clock = ledger.clock + 1;
  let next = ledger.next;
  const facts = ledger.facts.map((fact) => ({ ...fact }));
  for (const group of sorted?.facts ?? []) {
    // A run has one vote for a fact, its dearest report: the sessions of a run read each other's reports.
    const votes = {};
    for (const n of group.reports) {
      const report = reports[n - 1];
      if (report) votes[report.run] = dearer(report.cost, votes[report.run] ?? report.cost);
    }
    const costs = Object.values(votes);
    if (costs.length === 0) continue;
    const cost = costs.reduce(dearer);
    const points = costs.reduce((sum, c) => sum + POINTS[c], 0);
    const fact = facts.find((f) => f.id === group.id);
    if (!fact) facts.push({ id: next++, text: group.text, state: "candidate", cost, points, at: clock, life: 0 });
    // What was kept misled a session: the fact starts again as what the session found instead.
    else if (group.relation === "contradicts") Object.assign(fact, { text: group.text, state: "candidate", cost, points, at: clock });
    else {
      if (group.relation === "refines") fact.text = group.text;
      // A session fell into a retired trap: one report brings the line back, for twice as long.
      if (fact.state === "retired") Object.assign(fact, { state: "shown", life: fact.life * 2, at: clock });
      else if (fact.state === "candidate") Object.assign(fact, { cost: dearer(fact.cost, cost), points: fact.points + points, at: clock });
      // A report of a shown line counts for nothing: its session had the line.
    }
  }
  for (const fact of facts) {
    if (fact.state === "candidate" && fact.points >= ENTER) Object.assign(fact, { state: "shown", life: LIFE[fact.cost], at: clock });
    else if (fact.state === "shown" && clock - fact.at >= fact.life) Object.assign(fact, { state: "retired", at: clock });
  }
  const gone = (fact) =>
    (fact.state === "candidate" && clock - fact.at >= WAIT) || (fact.state === "retired" && clock - fact.at >= 2 * fact.life);
  return { clock, next, facts: facts.filter((fact) => !gone(fact)) };
};

// All three run inside a step. `source` names who gave the reports, unique per result (run id and step): a step that
// runs twice writes the same key.
export const saveTil = (project, source, til) =>
  til.length === 0 ? Effect.void : T3.store.entry(`${inbox(project)}${source}`, Til).set(til);

export const pending = (project) =>
  Effect.gen(function* () {
    const rows = yield* T3.store.entries(inbox(project), Til);
    const run = (key) => key.slice(inbox(project).length).split("/")[0];
    return {
      keys: rows.map((row) => row.key),
      reports: rows.flatMap((row) => row.value.map((report) => ({ ...report, run: run(row.key) }))),
      facts: kept(yield* ledgerOf(project).get).facts.map(({ id, text }) => ({ id, text })),
    };
  });

// The clock turns once, and the lines of the FAQ are given back, the dearest first. Reports that were sorted leave the
// store; unsorted ones wait for the judge of the next run.
export const turn = (project, taken, sorted) =>
  T3.store.transaction(
    Effect.gen(function* () {
      const ledger = settle(kept(yield* ledgerOf(project).get), taken.reports, sorted);
      yield* ledgerOf(project).set(ledger);
      if (sorted) for (const key of taken.keys) yield* T3.store.entry(key, Til).delete;
      return ledger.facts
        .filter((fact) => fact.state === "shown")
        .sort((a, b) => b.points - a.points)
        .slice(0, LINES)
        .map((fact) => fact.text);
    }),
  );
