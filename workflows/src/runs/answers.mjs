// What a person answered in T3, for a later run that goes on with the work: the texts in their order, each with the run and the step that asked. A step can run
// again, and then its text takes the place of the one before.
const S = Schema;
const Answers = S.Array(S.Struct({ at: S.String, said: S.String }));

// `key`: where the store has them. `told`: all of them as one text, null for none.
export const answersAt = (key) => {
  const entry = T3.store.entry(key, Answers);
  return {
    told: Effect.map(entry.get, (held) => (Option.getOrNull(held) ?? []).map(({ said }) => said).join("\n") || null),
    keep: (at, said) => Effect.asVoid(entry.update((held) => {
      const known = Option.getOrNull(held) ?? [], one = { at, said };
      return known.some((other) => other.at === at) ? known.map((other) => other.at === at ? one : other) : [...known, one];
    })),
  };
};
