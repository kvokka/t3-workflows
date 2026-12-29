// The repositories of each wave. Its loops run at the same time and end in any order.
export const waves = (loops) => Object.entries(Object.groupBy(loops, ({ wave }) => wave))
  .map(([wave, those]) => [wave, those.map(({ parent }) => parent.epic.repo).sort()]);
