// The documents of a program in its repository: the goal it was given and the plan it keeps.
import { stat } from "node:fs/promises";
import { isAbsolute, join, normalize, relative } from "node:path";
import { commitOf, git, regularPath, textAt } from "../git/read.mjs";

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
// Whether a goal in one line can't be meant as a text.
const isPath = (goal) => !/^\w+:\/\//.test(goal) && /^(?:\S+\.[a-z]\w*|(?:\.{0,2}|~)\/(?:\S+|.*\.[a-z]\w*))$/i.test(goal);
// Whether a program can have taken its goal away at `commit`, once it had reached that: the root PRD.md, and no other file.
export const isRetired = async (project, goal, commit) => goalPath(project, goal) === PRD && !!await git(project, ["log", "-1", "--format=%H", commit, "--", PRD]);
// Fails for the file of a goal without a word to plan by, and for one that nobody has committed. `base`: where the program starts. `going`: it goes on.
export const checkGoalText = async (project, goal, base, going) => {
  const commit = await commitOf(project, base ?? "HEAD"), found = await goalFile(project, goal, commit);
  if (found && !found.text.trim()) throw new Error(`${found.file}, the goal of the program, has no text`);
  if (found || (going && await isRetired(project, goal, commit))) return;
  const file = goalPath(project, goal);
  if (file && (isPath(goal.trim()) || (await stat(join(project, file)).catch(() => undefined))?.isFile()))
    throw new Error(`${file}, the goal of the program, is no file at ${commit}. Commit it first`);
};
// Whether the file that a goal names has a text at `commit`. A text goal has none.
export const goalStands = async (project, goal, commit) => !!(await goalFile(project, goal, commit))?.text.trim();
// The plan is a file of its own, written by the architect.
export const checkRoadmap = async (cwd, commit, goal, project = cwd) => {
  if (goalPath(project, goal) === ROADMAP) throw new Error(`The goal needs a file of its own: a program keeps its plan in ${ROADMAP}`);
  await regularPath(cwd, ROADMAP, commit, "The plan");
};
