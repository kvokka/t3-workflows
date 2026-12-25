// The commands on a GitHub issue: what a comment asks for, and what was started on its issue before.
import { EpicResult } from "../epic/schema.mjs";
import { issueComments } from "../github/comments.mjs";
import { json } from "../github/gh.mjs";
import { epicIssue, epicMark, markerParts } from "../github/markers.mjs";
import { readRequest, untrusted } from "../github/issues.mjs";
import { madeAs, proven } from "../github/proof.mjs";
import { digestOf } from "../github/proven.mjs";
import { sealedInput } from "../github/saved-input.mjs";
import { trustedIn } from "../github/trust.mjs";
import { epicsIn } from "../program/told.mjs";
import { EPIC, findRun, LOOP, PROGRAM, readResult } from "../runs/runs.mjs";

const S = Schema;

// What a comment for the workflows (`isCommand` of comments.mjs) asks for. `/t3 STOP` is `/t3 stop!`, with any number of `!`.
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

// The comment `id` of `repo` as GitHub has it. `issue` is null on a pull request and once it was edited. The times of a
// comment tell no edit of the same second, so its history does.
export const Comment = S.Struct({
  id: S.Number, node: S.String, digest: S.String, url: S.String, at: S.String, login: S.String, body: S.String, issue: S.NullOr(S.String),
});
const COMMENT = `query($id: ID!) { node(id: $id) { ... on IssueComment { databaseId url body createdAt lastEditedAt author { login }
  issue { url } pullRequest { url } userContentEdits(first: 1) { totalCount } } } }`;
export const readComment = (cwd, repo, id) => Effect.gen(function* () {
  const { node_id: node } = yield* json(cwd, "api", `repos/${repo}/issues/comments/${id}`);
  const { data: { node: c } } = yield* json(cwd, "api", "graphql", "-f", `query=${COMMENT}`, "-f", `id=${node}`);
  if (c?.databaseId !== id) return yield* Effect.fail(new Error(`GitHub shows no comment ${id} of ${repo}`));
  const edited = c.lastEditedAt || c.userContentEdits?.totalCount !== 0;
  return { id, node, digest: digestOf(c.body), url: c.url, at: c.createdAt, login: c.author?.login ?? "", body: c.body,
    issue: c.pullRequest || edited ? null : c.issue.url };
});
// The command still stands: nobody edited it since it was read, and the project still trusts who wrote it. A pause can lie
// between the reading and the act, so each step that acts asks again.
export const stands = (cwd, repo, said) => Effect.gen(function* () {
  const now = yield* readComment(cwd, repo, said.id);
  if (now.issue !== said.issue || now.digest !== said.digest || now.login !== said.login)
    return yield* Effect.fail(new Error(`${said.url} was edited after it was read. An edited command does nothing: write a new comment`));
  if (!(yield* trustedIn(cwd))(said.login))
    return yield* Effect.fail(new Error(`${said.login} is no longer on the list of trusted users, so ${said.url} does nothing. Cancel this run`));
});
// So does the request of its issue that gives a run its task. `text`: as it was read for this command. A run that goes on
// keeps its task whatever became of the issue, and only who wrote there counts.
export const requestStands = (cwd, issue, text) => Effect.gen(function* () {
  const now = yield* readRequest(cwd, issue);
  if (now.text === null) return yield* Effect.fail(new Error(`${untrusted(now)}. Nothing started`));
  if (text !== undefined && now.text !== text)
    return yield* Effect.fail(new Error(`${issue} was edited after it was read. Nothing started: write a new comment`));
});

// What was started on an issue, by the markers the runs leave: the one a run made the issue under says it for good, else
// the newest start or saved input. A late terminal marker belongs only to its own attempt.
const madeFor = (mark) => {
  const epic = epicIssue(mark);
  if (epic) return { workflow: EPIC, id: epic.id, part: true };
  const [workflow, id, part, extra] = markerParts(mark);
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

// `mark`: the marker a run made the issue under, if one did. `own`: those of the comments that a run wrote.
const foundIn = ({ comments }, mark, own, trusted, stop) => Effect.gen(function* () {
  const made = madeFor(mark);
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
    if (stop && !late && c.id && !c.lastEditedAt && trusted(c.author?.login))
      commands.set(`github/${c.id}`, commandOf(c.body).command);
    if (!own.includes(c)) continue;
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
export const readAsked = (cwd, url, trusted, stop, identity) =>
  Effect.gen(function* () {
    const issue = yield* issueComments(cwd, url);
    const own = yield* proven(url, issue.comments.nodes, identity);
    const ours = own.map((c) => c.body);
    const { found, boundary } = yield* foundIn(issue, yield* madeAs(url, issue, identity), own, trusted, stop);
    const outcomes = new Set(ours.flatMap((body) => {
      const end = epicMark(body);
      return end?.outcome && found?.workflow === EPIC && end.id === found.id ? [end.outcome] : [];
    }));
    const outcome = outcomes.size > 1 ? "conflict" : [...outcomes][0] ?? null;
    return { boundary, saved: found ? sealedInput(ours, found) : null, found, epics: epicsIn(ours), outcome };
  });
