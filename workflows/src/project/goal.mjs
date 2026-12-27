// The documents of a program in its repository: the goal it was given and the plan it keeps.
import { isAbsolute, normalize, relative } from "node:path";
import { commitOf, regularPath, textAt } from "../git/read.mjs";

export const ROADMAP = "ROADMAP.md"; // the names of the document catalog of Engineering Principles
export const PRD = "PRD.md";

const outside = (file) => file === ".." || file.startsWith("../");
// The path of a goal within the repository; null for one that is a text.
export const goalPath = (project, goal) => {
  const value = goal?.trim();
  if (!value || /[\r\n\0]/.test(value) || value.length > 4096) return null;
  const file = isAbsolute(value) ? relative(project, value) : normalize(value);
  if (outside(file)) throw new Error("A goal file must be inside the repository");
  return file;
};
// The file a goal names at `commit`, with its text; undefined for a text goal.
export const goalFile = async (project, goal, commit) => {
  const file = goalPath(project, goal);
  if (!file || !await regularPath(project, file, commit, "The goal")) return;
  return { file, text: await textAt(project, commit, file) };
};
// Fails for the file of a goal without a word to plan by. `base`: where a new program starts.
export const checkGoalText = async (project, goal, base) => {
  const found = await goalFile(project, goal, await commitOf(project, base ?? "HEAD"));
  if (found && !found.text.trim()) throw new Error(`${found.file}, the goal of the program, has no text`);
};
// Whether the file that a goal names has a text at `commit`. A text goal has none.
export const goalStands = async (project, goal, commit) => !!(await goalFile(project, goal, commit))?.text.trim();
// The plan is a file of its own, written by the architect.
export const checkRoadmap = async (cwd, commit, goal, project = cwd) => {
  if (goalPath(project, goal) === ROADMAP) throw new Error(`The goal needs a file of its own: a program keeps its plan in ${ROADMAP}`);
  await regularPath(cwd, ROADMAP, commit, "The plan");
};
