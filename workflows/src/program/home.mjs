// Which issue a program can report to, by what T3's store keeps under `program/<id>/issue` (`kept`): nothing, `{}` since a run
// was about to look for the program's own issue, or its `{ url }`.
//
// Without T3's globals: a run decides by it (issue.mjs), and so does the look before one (preflight.mjs).
import { foreignIssue, sameIssue } from "../github/proven.mjs";
import { hostIn } from "../project/platform.mjs";

// The marker under which a run opens the program's own issue.
export const ownMark = (id) => `<!-- t3 program ${id} -->`;

// Why a program without an issue can't open one from the checkout `cwd`, whose origin is at `address`; null for no reason.
export const homeless = (address, cwd) => {
  const host = address && hostIn(address);
  return host && ["github.com", "ssh.github.com", process.env.GH_HOST].includes(host) ? null
    : `A program reports to an issue on GitHub, and ${cwd} has no GitHub origin. Give it one, then start the program again.`;
};
// Why the program can't go on where its input says (`given`, an address or nothing), null for no reason. This much is known
// without GitHub. `origin`: the `owner/repository` of the checkout `cwd`.
export const astray = ({ id, given, kept, origin, cwd }) => {
  if (given && kept?.url && !sameIssue(given, kept.url)) return `Program ${id} reports to ${kept.url} and cannot switch its history to ${given}`;
  const address = given ?? kept?.url;
  return address ? foreignIssue(address, origin, cwd) : null;
};
// The same once GitHub has shown the issue that the input gives: its address and the marker a run made it under.
export const switched = ({ id, issue: { url, mark }, kept }) => {
  if (!kept || (kept.url ? sameIssue(url, kept.url) : mark === ownMark(id))) return null;
  return `Program ${id} ${kept.url ? `reports to ${kept.url}` : "was about to open an issue of its own"} and cannot switch its history to ${url}`;
};
