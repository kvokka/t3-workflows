// GitHub through the `gh` CLI, for the workflows that report to issues and open pull requests: the engine's own
// `issues` and `pullRequests` know no sub-issues. `gh` takes its repository from the folder it runs in, so every call
// names a checkout or a worktree of the repository it is about.
// A step may run twice. Each write first looks for what it would make and makes only what is missing. It finds an issue
// or a comment by the marker in its body, a pull request by its branch, and a relation by reading it.
import { exec } from "../engine/exec.mjs";

export const BODY_LIMIT = 60_000; // GitHub refuses a body over 65536 characters

export const gh = (cwd, ...args) =>
  Effect.flatMap(exec("gh", args, cwd), (r) =>
    r.code === 0 ? Effect.succeed(r.stdout.trim()) : Effect.fail(new Error(`gh ${args.slice(0, 2).join(" ")}: ${r.out.trim()}`)),
  );
export const json = (cwd, ...args) => Effect.map(gh(cwd, ...args), JSON.parse);
// What marks an issue or a comment as made by a run: an HTML comment, which GitHub does not show.
export const marker = (...parts) => `<!-- t3 ${parts.join(" ")} -->`;
const ARGUMENT = 131_071; // the bytes Linux passes gh in one argument
// GitHub counts a body in characters, Linux an argument in bytes: the start of `text` within both, ending on a whole character.
export const fit = (text, chars, bytes = ARGUMENT) => {
  const buffer = Buffer.from(text.slice(0, chars).replace(/[\uD800-\uDBFF]$/, ""));
  let end = Math.min(bytes, buffer.length);
  while ((buffer[end] & 0xc0) === 0x80) end--;
  return buffer.toString("utf8", 0, end);
};
const cut = "… [text shortened]";
const space = (mark) => 65_536 - mark.length - 2;
export const fitsMarker = (mark) => space(mark) >= cut.length && Buffer.byteLength(mark + cut) + 2 <= ARGUMENT;
export const marked = (body, mark) => {
  if (!fitsMarker(mark)) throw new Error("The record exceeds the GitHub comment limit");
  // Keep the whole marker.
  const limit = Math.min(BODY_LIMIT, space(mark));
  const bytes = ARGUMENT - Buffer.byteLength(mark) - 2;
  if (body.length > limit || Buffer.byteLength(body) > bytes)
    body = fit(body, limit - cut.length, bytes - Buffer.byteLength(cut)) + cut;
  return `${body}\n\n${mark}`;
};
