// GitHub through the `gh` CLI, for the workflows that report to issues and open pull requests: the engine's own
// `issues` and `pullRequests` know no sub-issues. Every call names a checkout or a worktree of the repository it is about,
// and goes to the repository of its origin, where the run pushes. By itself `gh` could choose another remote.
// A step may run twice. Each write first looks for what it would make and makes only what is missing. It finds an issue
// or a comment by the marker in its body, a pull request by its branch, and a relation by reading it.
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { exec } from "../engine/exec.mjs";
import { attempts, pauseAfter } from "../engine/network.mjs";
import { forPeople, hide, withoutCredentials } from "../engine/secrets.mjs";
import { tryPromise } from "../engine/step.mjs";
import { git } from "../git/tree.mjs";
import { ghRepoAt, nameOf } from "../project/platform.mjs";
import { LONGEST } from "../project/programs.mjs";
import { foreignIssue } from "./proven.mjs";

const BODY_MOST = 65_536; // the characters GitHub takes in a body
export const BODY_LIMIT = 60_000; // those of a text that a run writes
const PROOF = 200 + LONGEST; // for the signature and the hidden line that a comment gets as well (proof.mjs)

// The origin of a checkout: its `owner/repository`, and what `gh` calls it. Git expands `insteadOf` aliases.
export const originOf = (cwd) => Effect.map(git(cwd, "remote", "get-url", "origin"), (origin) => ({ name: nameOf(origin), target: ghRepoAt(origin) }));
// The credentials that `gh` reads. It gets these and no others, the one of `signedIn` in place of all where a call has that.
const TOKENS = ["GH_TOKEN", "GITHUB_TOKEN", "GH_ENTERPRISE_TOKEN", "GITHUB_ENTERPRISE_TOKEN"];
const tokensOf = (token) => token ? { GH_TOKEN: token, GH_ENTERPRISE_TOKEN: token }
  : Object.fromEntries(TOKENS.filter((name) => process.env[name]).map((name) => [name, process.env[name]]));
const envWith = (tokens) => ({ ...withoutCredentials(process.env), ...tokens });
// The place of a call: the folder of a checkout, or what `signedIn` made of it. A person can sign `gh` in with another account
// at any moment. So a look and the write that follows from it go out with the same `token`, and what the look says of the
// account holds for the write.
export const signedIn = (cwd) => Effect.gen(function* () {
  const origin = yield* originOf(cwd);
  const parts = origin.target.split("/");
  const { code, stdout, stderr, out } = yield* exec("gh", ["auth", "token", "--hostname", parts.length > 2 ? parts[0] : "github.com"], cwd, envWith(tokensOf()));
  const token = stdout.trim();
  // It prints the token as a line of one word, and can do so before it fails.
  const words = token.split("\n"), one = (line) => /^\S+$/.test(line);
  const said = hide(stderr, words.filter(one)).trim() || (token ? forPeople(hide(words.filter((line) => !one(line)).join("\n"), words.filter(one))) : out.trim());
  if (code !== 0) return yield* Effect.fail(new Error(`gh auth token: ${said || `it exited with ${code}`}`));
  if (!/^\S+$/.test(token)) return yield* Effect.fail(new Error(`gh auth token: ${token ? "it gave more than one word, and a token is one" : said || "it gave none"}`));
  return { cwd, origin, token };
});
// Whether a call only looks. That of an address looks unless it has a method or fields.
const looks = ([what, verb, ...rest]) => what !== "api" ? ["view", "list"].includes(verb)
  : verb === "graphql" ? !rest.some((arg) => /^query=\s*mutation\b/.test(arg)) : !rest.some((arg) => /^-/.test(arg));
// A call of `gh` with its exit code, for a caller that has something to say about a refusal. `gh repo view` alone does
// not know GH_REPO, so its caller names the repository. A query of `gh api` takes the repository for its placeholders alone.
// No token that it got stands in what this gives, which goes into results, errors, and the store.
// `tries`: how often it went out. `origin`: that of the checkout, where the caller has it already. The T3 server starts a process for each look.
export const ghResult = (at, args, known) => Effect.gen(function* () {
  const { cwd, origin = known, token } = typeof at === "string" ? { cwd: at } : at;
  const named = args[0] !== "api" || args.some((arg) => /\{(?:owner|repo)\}/.test(arg));
  const tokens = tokensOf(token);
  const env = { ...envWith(tokens), ...(named && { GH_REPO: (origin ?? (yield* originOf(cwd))).target }) };
  let said, tries = 1;
  for (; ; tries++) {
    said = yield* exec("gh", args, cwd, env);
    const pause = said.code && looks(args) ? pauseAfter(tries, said.out) : undefined;
    if (pause === undefined) break;
    yield* Effect.promise(() => delay(pause));
  }
  const { code, out, stdout } = said;
  // A number is no token, and an answer in JSON can have the same digits.
  const shown = (text) => hide(text, Object.values(tokens).filter((value) => !/^\d+$/.test(value)));
  return { code, tries, out: shown(out), stdout: shown(stdout) };
});
const said = (args) => (r) =>
  r.code === 0 ? Effect.succeed(r.stdout.trim()) : Effect.fail(Object.assign(new Error(`gh ${args.slice(0, 2).join(" ")}: ${r.out.trim()}${attempts(r.tries)}`), { tries: r.tries }));
export const gh = (at, ...args) => Effect.flatMap(ghResult(at, args), said(args));
// Fails unless `url`, an issue or a comment, belongs to the origin of `cwd`, which it gives. Whose words count, where a run
// starts and where it answers all follow from the checkout, so another repository's issue must not get in.
export const ownUrl = (cwd, url, origin) => Effect.flatMap(origin ? Effect.succeed(origin) : originOf(cwd), (origin) => {
  const why = foreignIssue(url, origin.name, cwd);
  return why ? Effect.fail(new Error(why)) : Effect.succeed(origin);
});
export const json = (at, ...args) => Effect.map(gh(at, ...args), JSON.parse);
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
export const fits = (body) => [...body].length <= BODY_MOST;
// Gives an issue or a pull request (`kind`) the text `body`. One of a person can be longer than an argument.
export const giveBody = (at, kind, url, body) => Buffer.byteLength(body) <= ARGUMENT ? gh(at, kind, "edit", url, "--body", body)
  : Effect.flatMap(tryPromise(() => mkdtemp(join(tmpdir(), "t3-text-"))), (folder) => Effect.ensuring(Effect.gen(function* () {
    const file = join(folder, "body.md");
    yield* tryPromise(() => writeFile(file, body));
    return yield* gh(at, kind, "edit", url, "--body-file", file);
  }), Effect.promise(() => rm(folder, { recursive: true, force: true }))));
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
