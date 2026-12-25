// GitHub through the `gh` CLI, for the workflows that report to issues and open pull requests: the engine's own
// `issues` and `pullRequests` know no sub-issues. Every call names a checkout or a worktree of the repository it is about,
// and goes to the repository of its origin, where the run pushes. By itself `gh` could choose another remote.
// A step may run twice. Each write first looks for what it would make and makes only what is missing. It finds an issue
// or a comment by the marker in its body, a pull request by its branch, and a relation by reading it.
import { exec } from "../engine/exec.mjs";
import { git } from "../git/tree.mjs";
import { ghRepoAt, nameOf } from "../project/platform.mjs";

export const BODY_LIMIT = 60_000; // GitHub refuses a body over 65536 characters
const PROOF = 2000; // of those, for the signature in front of a record (proof.mjs)

// The origin of a checkout: its `owner/repository`, and what `gh` calls it. Git expands `insteadOf` aliases.
export const originOf = (cwd) => Effect.map(git(cwd, "remote", "get-url", "origin"), (origin) => ({ name: nameOf(origin), target: ghRepoAt(origin) }));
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
  const [, repository] = /^https?:\/\/[^/]+\/([^/]+\/[^/]+)\/issues\/\d+(?:#.*)?$/.exec(url) ?? [];
  return repository?.toLowerCase() === name.toLowerCase() ? Effect.succeed(url)
    : Effect.fail(new Error(`${url} is no issue of ${name}, the origin of ${cwd}`));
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
const cut = "… [text shortened]";
const space = (mark) => 65_536 - PROOF - mark.length - 2;
export const fitsMarker = (mark) => space(mark) >= cut.length && Buffer.byteLength(mark + cut) + 2 <= ARGUMENT - PROOF;
export const marked = (body, mark) => {
  if (!fitsMarker(mark)) throw new Error("The record exceeds the GitHub comment limit");
  // Keep the whole marker.
  const limit = Math.min(BODY_LIMIT, space(mark));
  const bytes = ARGUMENT - PROOF - Buffer.byteLength(mark) - 2;
  if (body.length > limit || Buffer.byteLength(body) > bytes)
    body = fit(body, limit - cut.length, bytes - Buffer.byteLength(cut)) + cut;
  return `${body}\n\n${mark}`;
};
