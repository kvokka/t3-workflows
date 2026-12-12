// The commands of the owner on a GitHub issue (github-comment.mjs): what a comment asks for, and what was started on
// its issue before.
import { gh, issueComments, marker } from "./github.mjs";
import { EPIC, PROGRAM } from "./program-keys.mjs";
import { goalOf } from "./program-issue.mjs";
import { epicsIn } from "./program-told.mjs";

const S = Schema;

// What a comment for the workflows (`isCommand` of github.mjs) asks for; null when it is no command there is. `/t3 STOP` is `/t3 stop!`, with any number of `!`.
export const commandOf = (body) => {
  const [, word = "", bang] = /^\/t3\s+([a-z]+)(!*)$/i.exec(body.trim()) ?? [];
  const name = word.toLowerCase();
  if (name === "stop") return bang || word === "STOP" ? "stop!" : "stop";
  if (bang) return null;
  return name === "continue" ? "resume" : [PROGRAM, EPIC, "resume"].includes(name) ? name : null;
};

// The comment `id` of `repo` as GitHub has it; `issue` is null on a pull request.
export const Comment = S.Struct({ node: S.String, url: S.String, login: S.String, body: S.String, issue: S.NullOr(S.String) });
export const readComment = (cwd, repo, id) =>
  Effect.map(gh(cwd, "api", `repos/${repo}/issues/comments/${id}`), (text) => {
    const c = JSON.parse(text);
    const [on] = c.html_url.split("#");
    return { node: c.node_id, url: c.html_url, login: c.user?.login ?? "", body: c.body, issue: on.includes("/issues/") ? on : null };
  });

// What was started on an issue, by the markers the runs leave: its body says it for good (an issue a run made), else
// the newest comment that has one. Only what our own login wrote counts: anyone may write a marker.
const MADE = /<!-- t3 (program|epic|review-loop) ([0-9a-f]+)(?: (\w\S*))?/;
export const foundIn = ({ viewerDidAuthor, body, comments }) => {
  const made = viewerDidAuthor ? MADE.exec(body) : null;
  const [, workflow, id] = made ?? comments.nodes.filter((c) => c.viewerDidAuthor).map((c) => MADE.exec(c.body)).findLast(Boolean) ?? [];
  return workflow ? { workflow, id, part: Boolean(made?.[3]) } : null;
};
// `epics`: every epic started on the issue, the newest first; `passed`: what was found is an epic that is done.
export const readAsked = (cwd, url) =>
  Effect.map(issueComments(cwd, url), (issue) => {
    const ours = issue.comments.nodes.filter((c) => c.viewerDidAuthor).map((c) => c.body);
    const found = foundIn(issue);
    const passed = ours.some((body) => body.includes(marker(EPIC, found?.id, "end")) && /^## The epic `\w+` passed:/.test(body));
    return { goal: goalOf(issue), found, epics: epicsIn(ours), passed };
  });
