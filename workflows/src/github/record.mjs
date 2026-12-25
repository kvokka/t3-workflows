// The closing record of a milestone, in the marker of the comment that closes its issue.
import { plainKey } from "../engine/keys.mjs";
import { fitsMarker, marker } from "./gh.mjs";

// `owed`: the stand checks the milestone still owes, sealed for the next plans or a word that this T3 keeps them.
// GitHub folds newlines in comment bodies. The record keeps the exact remaining task
// and the accepted revisions independently of Markdown and the owner's wording.
export const closureMark = (id, m, choice, fell, repos, rest, epic = null, { pairs, owed = null } = {}) => {
  const heads = choice === "merge" ? repos.map(({ repo, head }) =>
    ({ repo, head, ...(pairs?.[repo] && { pair: pairs[repo] }) })) : [];
  const proof = { choice, fell, heads, rest: choice === "merge" ? rest : null, epic: choice === "merge" ? epic : null, owed };
  return marker("program", id, m, "closed", Buffer.from(JSON.stringify(proof)).toString("base64"));
};

// The epic plans before its commit IDs exist. Their encoded size is fixed.
export const closureError = (parent, names, rest, epic) => {
  const [id, m] = plainKey(parent.key).split("/");
  const repos = names.map((repo) => ({ repo, head: "0".repeat(40) }));
  return fitsMarker(closureMark(id, m, "merge", false, repos, rest?.trim() || null, epic)) ? null :
    "The milestone record exceeds the GitHub comment limit. Shorten rest or link the remaining task in the roadmap.";
};
