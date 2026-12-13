// The commands of the owner on a GitHub issue (github-comment.mjs): what a comment asks for, and what was started on
// its issue before.
import { gh, issueComments } from "./github.mjs";
import { EPIC, PROGRAM } from "./program-keys.mjs";
import { savedInput } from "./resume-input.mjs";
import { EpicResult } from "./epic-schema.mjs";
import { readResult } from "./shell.mjs";
import { epicsIn } from "./program-told.mjs";

const S = Schema;

// What a comment for the workflows (`isCommand` of github.mjs) asks for. `/t3 STOP` is `/t3 stop!`, with any number of `!`.
export const commandOf = (body) => {
  const patch = /^\/t3\s+resume\s+(\{[^]*\})$/i.exec(body.trim());
  if (patch) {
    try {
      return { command: "resume", changes: JSON.parse(patch[1]) };
    } catch {
      return {};
    }
  }
  const [, word = "", bang] = /^\/t3\s+([a-z]+)(!*)$/i.exec(body.trim()) ?? [];
  const name = word.toLowerCase();
  if (name === "stop") return { command: bang || word === "STOP" ? "stop!" : "stop" };
  if (bang) return {};
  return { command: name === "continue" ? "resume" : [PROGRAM, EPIC, "resume"].includes(name) ? name : null };
};

// The comment `id` of `repo` as GitHub has it; `issue` is null on a pull request.
export const Comment = S.Struct({
  id: S.Number, node: S.String, url: S.String, at: S.String, login: S.String, body: S.String, issue: S.NullOr(S.String),
});
export const readComment = (cwd, repo, id) =>
  Effect.map(gh(cwd, "api", `repos/${repo}/issues/comments/${id}`), (text) => {
    const c = JSON.parse(text);
    const [on] = c.html_url.split("#");
    return { id: c.id, node: c.node_id, url: c.html_url, at: c.created_at, login: c.user?.login ?? "", body: c.body,
      issue: on.includes("/issues/") && c.created_at === c.updated_at && c.id === id ? on : null };
  });

// What was started on an issue, by the markers the runs leave: its body says it for good (an issue a run made), else
// the newest start or saved input. A late terminal marker belongs only to its own attempt.
const MADE = /<!-- t3 (program|epic|review-loop) ([0-9a-f]+)(?: (\w\S*)[^\n]*)? -->$/;
const START = /<!-- t3 (program|epic|review-loop) ([0-9a-f]+) (?:started|input)(?: ([\w-]+))? -->$/;
export const foundIn = ({ viewerDidAuthor, body, comments }) => {
  const made = viewerDidAuthor ? MADE.exec(body.trimEnd()) : null;
  const starts = new Map();
  for (const c of comments.nodes) {
    if (!c.viewerDidAuthor || c.lastEditedAt) continue;
    const match = START.exec(c.body.trimEnd());
    if (!match || (made && (made[1] !== match[1] || made[2] !== match[2]))) continue;
    // A delayed second marker for the same attempt does not move it ahead of the next one.
    starts.set(match[3] ?? match[2], match);
  }
  const [, workflow, id, started] = [...starts.values()].at(-1) ?? made?.slice(0, 3) ?? [];
  if (!workflow) return null;
  return { workflow, id, part: Boolean(made?.[3]), ...(workflow === PROGRAM && started ? { started } : {}) };
};
// A run can be cancelled between the final comment, its store write and onEnd.
export const epicOutcome = (id, run, marked) => Effect.gen(function* () {
  const local = yield* readResult(id, EpicResult);
  const terminal = { passed: "completed", failed: "completed", stopped: "stopped", cancelled: "cancelled" };
  if (marked === "conflict" || (local && local.disposition !== marked) ||
      (run && run.endedAt !== null && (marked ? terminal[marked] !== run.status : run.status === "completed")))
    return "conflict";
  return marked;
});

// Every epic started on the issue, newest first, and its final disposition if recorded.
export const readAsked = (cwd, url, stop) =>
  Effect.map(issueComments(cwd, url), (issue) => {
    const ours = issue.comments.nodes.filter((c) => c.viewerDidAuthor && !c.lastEditedAt).map((c) => c.body);
    const index = stop ? issue.comments.nodes.findIndex((c) => c.id === stop.node) : -1;
    const found = foundIn(index < 0 ? issue : { ...issue, comments: { nodes: issue.comments.nodes.slice(0, index) } });
    // The order of markers settles ties within GitHub's one-second resolution.
    const boundary = stop && { at: Date.parse(stop.at), marked: index >= 0 && (found?.started ?? found?.id) };
    const outcomes = new Set(ours.flatMap((body) => {
      const match = /<!-- t3 epic ([0-9a-f]+) end (passed|failed|stopped|cancelled) -->$/.exec(body.trimEnd());
      return match && found?.workflow === EPIC && match[1] === found.id ? [match[2]] : [];
    }));
    const outcome = outcomes.size > 1 ? "conflict" : [...outcomes][0] ?? null;
    return { boundary, goal: `${issue.title}\n\n${issue.body}`.trim(), saved: found ? savedInput(issue.comments.nodes, found) : null, found, epics: epicsIn(ours), outcome };
  });
