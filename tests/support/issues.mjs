// Issues of programs and epics on the played GitHub: those that a run made, and those that only say so.
import { vouchIssue } from "./records.mjs";

export const part = (n, body, repo = "shop") => ({
  url: `https://github.com/o/${repo}/issues/${n}`, state: "CLOSED", stateReason: "COMPLETED", viewerDidAuthor: true, body,
});
// A part that a run made, by the marker in its body.
const own = (made) => (vouchIssue(made.url, made.body), made);
export const milestone = (n, mark) => own(part(n, `<!-- t3 program ${mark} -->`));
// The issue an epic made for `api`, and one that only says so.
export const claim = (n, epic) => part(n, `<!-- t3 epic ${epic} api -->`, "api");
export const task = (n, epic) => own(claim(n, epic));
