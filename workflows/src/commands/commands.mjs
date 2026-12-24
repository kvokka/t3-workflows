// The commands of the owner on a GitHub issue (github-comment.mjs): what a comment asks for, and what was started on
// its issue before.
import { gh, issueComments } from "../github/github.mjs";
import { EPIC, PROGRAM } from "../program/keys.mjs";
import { savedInput } from "../github/saved-input.mjs";
import { EpicResult } from "../epic/schema.mjs";
import { OWNERS } from "../settings/connected.mjs";
import { epicIssue, epicMark, markerParts } from "../github/markers.mjs";
import { LOOP, findRun, readResult } from "../runs/runs.mjs";
import { epicsIn } from "../program/told.mjs";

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
const madeFor = (body) => {
  const epic = epicIssue(body);
  if (epic) return { workflow: EPIC, id: epic.id, part: true };
  const [workflow, id, part, extra] = markerParts(body);
  return workflow === PROGRAM && /^[0-9a-f]+$/.test(id) && (!part || /^m[1-9]\d*$/.test(part)) && !extra
    ? { workflow, id, part: !!part } : null;
};
const startOf = (body) => {
  const [workflow, id, type, started, extra] = markerParts(body);
  if (!/^[0-9a-f]+$/.test(id) || extra) return null;
  if (workflow === LOOP && type === "started" && !started) return { workflow, id };
  if (type !== "started" && type !== "input") return null;
  if (workflow === EPIC && started === id) return { workflow, id };
  return workflow === PROGRAM && started && /^[\w-]+$/.test(started) ? { workflow, id, started } : null;
};

const foundIn = ({ viewerDidAuthor, body, comments }, stop) => Effect.gen(function* () {
  const made = viewerDidAuthor ? madeFor(body) : null;
  const starts = new Set(), commands = new Map();
  const boundary = stop && { at: Date.parse(stop.at), rejected: new Set() };
  let found = made;
  let late = false;
  for (const c of comments.nodes) {
    if (stop && c.id === stop.node) {
      boundary.marked = found?.started ?? found?.id;
      late = true;
      continue;
    }
    if (c.lastEditedAt) continue;
    if (stop && !late && c.id && OWNERS.includes(c.author?.login))
      commands.set(`github/${c.id}`, commandOf(c.body).command);
    if (!c.viewerDidAuthor) continue;
    const start = startOf(c.body);
    if (!start || (made && (made.workflow !== start.workflow || made.id !== start.id))) continue;
    const id = start.started ?? start.id;
    // A delayed second marker for the same attempt does not move it ahead of the next one.
    if (starts.has(id)) continue;
    starts.add(id);
    if (late) {
      // A queued stop can precede the start reply on GitHub. A later marker
      // needs T3's earlier timestamp and an exact key from this issue.
      const run = yield* findRun({ workflow: start.workflow, keyPrefix: "github/" }, (r) => r.id === id);
      if (!run || !(Date.parse(run.startedAt) < boundary.at) ||
          ![start.workflow, "resume"].includes(commands.get(run.key))) {
        // A lookup by program tag may see this same restart again.
        boundary.rejected.add(id);
        continue;
      }
    }
    found = { ...start, part: !!made?.part };
  }
  return { found, boundary };
});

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
  Effect.gen(function* () {
    const issue = yield* issueComments(cwd, url);
    const ours = issue.comments.nodes.filter((c) => c.viewerDidAuthor && !c.lastEditedAt).map((c) => c.body);
    const { found, boundary } = yield* foundIn(issue, stop);
    const outcomes = new Set(ours.flatMap((body) => {
      const end = epicMark(body);
      return end?.outcome && found?.workflow === EPIC && end.id === found.id ? [end.outcome] : [];
    }));
    const outcome = outcomes.size > 1 ? "conflict" : [...outcomes][0] ?? null;
    return { boundary, goal: `${issue.title}\n\n${issue.body}`.trim(), saved: found ? savedInput(issue.comments.nodes, found) : null, found, epics: epicsIn(ours), outcome };
  });
