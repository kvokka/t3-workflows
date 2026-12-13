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
export const Comment = S.Struct({ node: S.String, url: S.String, login: S.String, body: S.String, issue: S.NullOr(S.String) });
export const readComment = (cwd, repo, id) =>
  Effect.map(gh(cwd, "api", `repos/${repo}/issues/comments/${id}`), (text) => {
    const c = JSON.parse(text);
    const [on] = c.html_url.split("#");
    return { node: c.node_id, url: c.html_url, login: c.user?.login ?? "", body: c.body, issue: on.includes("/issues/") && c.created_at === c.updated_at ? on : null };
  });

// What was started on an issue, by the markers the runs leave: its body says it for good (an issue a run made), else
// the newest comment that has one. Only what our own login wrote counts: anyone may write a marker.
const MADE = /<!-- t3 (program|epic|review-loop) ([0-9a-f]+)(?: (\w\S*)[^\n]*)? -->$/;
export const foundIn = ({ viewerDidAuthor, body, comments }) => {
  const made = viewerDidAuthor ? MADE.exec(body.trimEnd()) : null;
  const ours = comments.nodes.filter((c) => c.viewerDidAuthor && !c.lastEditedAt).map((c) => c.body.trimEnd());
  const [, workflow, id] = made ?? ours.map((body) => MADE.exec(body)).findLast(Boolean) ?? [];
  if (!workflow) return null;
  if (workflow !== PROGRAM) return { workflow, id, part: Boolean(made?.[3]) };
  const start = new RegExp(`<!-- t3 ${workflow} ${id} started ([\\w-]+) -->$`);
  const started = start.exec(ours.findLast((body) => start.test(body)))?.[1];
  return { workflow, id, part: Boolean(made?.[3]), ...(started ? { started } : {}) };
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
export const readAsked = (cwd, url) =>
  Effect.map(issueComments(cwd, url), (issue) => {
    const ours = issue.comments.nodes.filter((c) => c.viewerDidAuthor && !c.lastEditedAt).map((c) => c.body);
    const found = foundIn(issue);
    const outcomes = new Set(ours.flatMap((body) => {
      const match = /<!-- t3 epic ([0-9a-f]+) end (passed|failed|stopped|cancelled) -->$/.exec(body.trimEnd());
      return match && found?.workflow === EPIC && match[1] === found.id ? [match[2]] : [];
    }));
    const outcome = outcomes.size > 1 ? "conflict" : [...outcomes][0] ?? null;
    return { goal: `${issue.title}\n\n${issue.body}`.trim(), saved: found ? savedInput(issue.comments.nodes, found) : null, found, epics: epicsIn(ours), outcome };
  });
