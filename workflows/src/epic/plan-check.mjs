// Check the parts of a plan the workflow must be able to route without ambiguity.
import { MAP } from "../project/platform.mjs";

export const planErrors = (draft, names) => {
  const tasks = draft.repos.map((r) => r.repo);
  const sides = draft.seams.flatMap((s) => [s.provider, ...s.consumers]);
  const unknown = [...new Set([...tasks, ...sides].filter((name) => !names.includes(name)))];
  const outside = [...new Set(sides.filter((name) => !tasks.includes(name)))];
  const duplicates = [...new Set(tasks.filter((name, i) => tasks.indexOf(name) !== i))];
  return [
    (!draft.title.trim() || Array.from(draft.title).length > 70) && "the title must have 1 to 70 characters",
    (!draft.criteria.length || draft.criteria.some((c) => !c.trim())) && "the plan must have non-empty criteria",
    !tasks.length && "it gives no repository a task",
    duplicates.length > 0 && `more than one task for ${duplicates.join(", ")}`,
    draft.repos.some((r) => !r.task.trim() || !r.done.trim()) && "each task needs a non-empty task and done",
    unknown.length > 0 && `${MAP} names no repository ${unknown.join(", ")}`,
    outside.length > 0 && `a seam names ${outside.join(", ")}, which has no task in the plan`,
    draft.seams.some((s) => !s.need.trim() || !s.consumers.length || s.consumers.includes(s.provider) || new Set(s.consumers).size !== s.consumers.length) &&
      "each seam needs a non-empty need and distinct consumers other than its provider",
  ].filter(Boolean);
};
