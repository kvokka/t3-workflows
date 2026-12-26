// GitHub through the `gh` CLI, for the workflows that report to issues and open pull requests: the engine's own
// `issues` and `pullRequests` know no sub-issues. Every call names a checkout or a worktree of the repository it is about,
// and goes to the repository of its origin, where the run pushes. By itself `gh` could choose another remote.
// A step may run twice. Each write first looks for what it would make and makes only what is missing. It finds an issue
// or a comment by the marker in its body, a pull request by its branch, and a relation by reading it.
import { stat } from "node:fs/promises";
import { join } from "node:path";
import { exec } from "../engine/exec.mjs";
import { tryPromise } from "../engine/step.mjs";
import { optional } from "../git/read.mjs";
import { commonOf } from "../git/registry.mjs";
import { git } from "../git/tree.mjs";
import { ghRepoAt, nameOf } from "../project/platform.mjs";
import { foreignIssue } from "./proven.mjs";

const BODY_MOST = 65_536; // the characters GitHub takes in a body
export const BODY_LIMIT = 60_000; // those of a text that a run writes
const PROOF = 2000; // for the signature in front of a record (proof.mjs)

// What tells one checkout from another in its place, and one state of the settings of its repository from the next. Null where
// a path is gone.
const stampOf = async (paths) => {
  const files = await Promise.all(paths.map((path) => stat(path).catch(optional)));
  return files.every(Boolean) ? files.map((file) => [file.ino, file.isFile() ? file.ctimeMs : file.birthtimeMs]).join() : null;
};
// The origin of a checkout: its `owner/repository`, and what `gh` calls it. Git expands `insteadOf` aliases. Every call of
// `gh` needs it, and the T3 server would start a process each time. So an answer holds until somebody replaces the checkout or
// writes the settings of its repository. Those of the person can change as well, and nobody watches them.
const LASTS = 60_000; // ms
const origins = new Map();
export const originOf = (cwd) => Effect.gen(function* () {
  const known = origins.get(cwd);
  if (known && performance.now() < known.until && (yield* tryPromise(() => stampOf(known.files))) === known.stamp) return known.origin;
  const own = join(cwd, ".git");
  const kind = yield* tryPromise(() => stat(own).catch(optional));
  const files = kind && [own, join(kind.isFile() ? yield* tryPromise(() => commonOf(cwd)) : own, "config")];
  const stamp = files && (yield* tryPromise(() => stampOf(files))); // before the answer, so that no later change gets lost
  const address = yield* git(cwd, "remote", "get-url", "origin");
  const origin = { name: nameOf(address), target: ghRepoAt(address) };
  if (stamp) origins.set(cwd, { origin, files, stamp, until: performance.now() + LASTS });
  return origin;
});
// A call of `gh` with its exit code, for a caller that has something to say about a refusal. `gh repo view` alone does
// not know GH_REPO, so its caller names the repository.
export const ghResult = (cwd, args) => Effect.flatMap(originOf(cwd), ({ target }) => exec("gh", args, cwd, { ...process.env, GH_REPO: target }));
export const gh = (cwd, ...args) =>
  Effect.flatMap(ghResult(cwd, args), (r) =>
    r.code === 0 ? Effect.succeed(r.stdout.trim()) : Effect.fail(new Error(`gh ${args.slice(0, 2).join(" ")}: ${r.out.trim()}`)),
  );
// Fails unless `url`, an issue or a comment, belongs to the origin of `cwd`. Whose words count, where a run starts and
// where it answers all follow from the checkout, so another repository's issue must not get in.
export const ownUrl = (cwd, url) => Effect.flatMap(originOf(cwd), ({ name }) => {
  const why = foreignIssue(url, name, cwd);
  return why ? Effect.fail(new Error(why)) : Effect.succeed(url);
});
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
export const fits = (body) => body.length <= BODY_MOST && Buffer.byteLength(body) <= ARGUMENT;
const cut = "… [text shortened]";
const space = (mark) => BODY_MOST - PROOF - mark.length - 2;
export const fitsMarker = (mark) => space(mark) >= cut.length && Buffer.byteLength(mark + cut) + 2 <= ARGUMENT - PROOF;
// For a text of the run itself. One of a person never gets shorter.
export const marked = (body, mark) => {
  if (!fitsMarker(mark)) throw new Error("The record exceeds the GitHub comment limit");
  // Keep the whole marker.
  const limit = Math.min(BODY_LIMIT, space(mark));
  const bytes = ARGUMENT - PROOF - Buffer.byteLength(mark) - 2;
  if (body.length > limit || Buffer.byteLength(body) > bytes)
    body = fit(body, limit - cut.length, bytes - Buffer.byteLength(cut)) + cut;
  return `${body}\n\n${mark}`;
};
