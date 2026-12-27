// The commands on a GitHub issue: what a comment asks for, and what was started on its issue before.
import { plainKey } from "../engine/keys.mjs";
import { EpicResult } from "../epic/schema.mjs";
import { issueComments } from "../github/comments.mjs";
import { json, marker } from "../github/gh.mjs";
import { epicIssue, epicMark, markerParts } from "../github/markers.mjs";
import { readRequest, untrusted } from "../github/issues.mjs";
import { madeAs, placeOf, proven } from "../github/proof.mjs";
import { digestOf } from "../github/proven.mjs";
import { byPlace, commentIn } from "../github/said.mjs";
import { sealedInput } from "../github/saved-input.mjs";
import { trustedIn } from "../github/trust.mjs";
import { epicsOn } from "../program/told.mjs";
import { EPIC, findRun, LOOP, PROGRAM, readResult, starterOf } from "../runs/runs.mjs";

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

// The comment `id` of `repo` as GitHub has it, null once it was deleted. `issue` is null on a pull request and once it was edited. The times of a
// comment tell no edit of the same second, so its history does.
export const Comment = S.Struct({
  id: S.Number, node: S.String, digest: S.String, url: S.String, at: S.String, login: S.String, body: S.String, issue: S.NullOr(S.String),
});
const COMMENT = `query($id: ID!) { node(id: $id) { ... on IssueComment { databaseId url body createdAt lastEditedAt author { login }
  issue { url } pullRequest { url } userContentEdits(first: 1) { totalCount } } } }`;
export const readComment = (cwd, repo, id) => Effect.gen(function* () {
  const found = yield* Effect.catch(json(cwd, "api", `repos/${repo}/issues/comments/${id}`), (cause) =>
    cause.message.includes("HTTP 404") ? Effect.succeed(null) : Effect.fail(cause));
  if (!found) return null;
  const { data: { node: c } } = yield* json(cwd, "api", "graphql", "-f", `query=${COMMENT}`, "-f", `id=${found.node_id}`);
  if (!c) return null;
  if (c.databaseId !== id) return yield* Effect.fail(new Error(`GitHub shows another comment than ${id} of ${repo}`));
  const edited = c.lastEditedAt || c.userContentEdits?.totalCount !== 0;
  return { id, node: found.node_id, digest: digestOf(c.body), url: c.url, at: c.createdAt, login: c.author?.login ?? "", body: c.body,
    issue: c.pullRequest || edited ? null : c.issue.url };
});
// Why the command no longer stands, null while it does: somebody edited or deleted it since it was read, or the project no
// longer trusts who wrote it. A pause can lie between the reading and the act, so each step that acts asks again.
export const refusalOf = (cwd, repo, said) => Effect.gen(function* () {
  const now = yield* readComment(cwd, repo, said.id);
  if (!now) return `${said.url} was deleted after it was read, so it does nothing`;
  if (now.issue !== said.issue || now.digest !== said.digest || now.login !== said.login)
    return `${said.url} was edited after it was read. An edited command does nothing: write a new comment`;
  return (yield* trustedIn(cwd))(said.login) ? null : `${said.login} is no longer on the list of trusted users, so ${said.url} does nothing`;
});
// The same for the request on GitHub that gives a run its task. `text`: that of the issue, as it was read for this command. A run that goes on keeps its
// task whatever became of the issue, and only the people count who wrote it, `writers`.
export const requestRefusal = (cwd, issue, { text, writers }) => writers
  ? Effect.map(trustedIn(cwd), (trusted) => {
    const by = writers.find((who) => !trusted(who));
    return by === undefined ? null : `${untrusted({ url: issue, by })}.`;
  }) : Effect.map(readRequest(cwd, issue), (now) => now.text === null ? `${untrusted(now)}.`
    : now.text !== text ? "The issue was edited after the command was read, so write the command again." : null);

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

// What a run can say of its start on the issue. The place of an attempt is that of its first word, also where that is gone.
const marksOf = ({ workflow, id, started = id }) => workflow === LOOP ? [marker(LOOP, id, "started")] : ["started", "input"].map((what) => marker(workflow, id, what, started));
// `mark`: the marker a run made the issue at `url` under, if one did. `own`: the comments that runs wrote (`proven`). The last attempt
// is the newest, wherever GitHub shows its comments. `stop`: the comment of a waiting stop, for which a start behind it counts
// only on proof.
const foundIn = (url, { comments: { nodes } }, mark, own, trusted, stop) => Effect.gen(function* () {
  const made = madeFor(mark);
  const attempts = new Map();
  for (const { body } of own) {
    const start = startOf(body);
    const id = start?.started ?? start?.id;
    if (!start || attempts.has(id) || (made && (made.workflow !== start.workflow || made.id !== start.id))) continue;
    attempts.set(id, { id, start, ...(yield* placeOf(url, marksOf(start))) });
  }
  const boundary = stop && { at: Date.parse(stop.at), rejected: new Set() };
  const at = stop ? nodes.findIndex((c) => c.id === stop.node) : -1;
  const before = at < 0 ? nodes : nodes.slice(0, at);
  let found = made;
  if (at >= 0) boundary.marked = made?.id;
  for (const { id, start, first } of [...attempts.values()].sort(byPlace)) {
    if (at >= 0 && first > commentIn(nodes[at].url)) {
      // A queued stop can precede the start reply on GitHub. A later marker
      // needs T3's earlier timestamp and a start by a command on this issue.
      const run = yield* findRun({ workflow: start.workflow, keyPrefix: "github/" }, (r) => r.id === id);
      const by = run && before.find((c) => c.id && plainKey(run.key) === `github/${c.id}`);
      if (!run || !(Date.parse(run.startedAt) < boundary.at) || !(yield* starterOf(run)) ||
          !by || by.lastEditedAt || !trusted(by.author?.login) || ![start.workflow, "resume"].includes(commandOf(by.body).command)) {
        // A lookup by program tag may see this same restart again.
        boundary.rejected.add(id);
        continue;
      }
    } else if (at >= 0) boundary.marked = id;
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
    const { found, boundary } = yield* foundIn(url, issue, yield* madeAs(url, issue, identity), own, trusted, stop);
    const outcomes = new Set(ours.flatMap((body) => {
      const end = epicMark(body);
      return end?.outcome && found?.workflow === EPIC && end.id === found.id ? [end.outcome] : [];
    }));
    const outcome = outcomes.size > 1 ? "conflict" : [...outcomes][0] ?? null;
    return { boundary, saved: found ? sealedInput(ours, found) : null, found, epics: yield* epicsOn(url, ours), outcome };
  });
