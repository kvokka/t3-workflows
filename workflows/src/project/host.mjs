// What a run needs of the machine it runs on. All of it is looked for before the first session: a program, an author or
// an access that is missing would otherwise show only after the sessions were paid for.
import { setTimeout as delay } from "node:timers/promises";
import { attempts, pauseAfter } from "../engine/network.mjs";
import { forPeople } from "../engine/secrets.mjs";
import { tryPromise, withAdvice } from "../engine/step.mjs";
import { git } from "../git/read.mjs";
import { commonOf } from "../git/registry.mjs";
import { addressOf, hostIn, nameOf } from "./platform.mjs";
import { call, checkPrograms } from "./programs.mjs";

// Whom Git names as the author of a commit in `path`.
export const authorIn = async (path) => {
  try {
    await git(path, ["var", "GIT_AUTHOR_IDENT"]);
    return (await git(path, ["var", "GIT_COMMITTER_IDENT"])).replace(/ \d+ [+-]\d+\s*$/, "");
  } catch (cause) {
    if (cause.cause?.code !== 128) throw cause;
    throw new Error(`Git has no author for commits in ${path}. Set one with: git config --global user.name '<name>' && ` +
      "git config --global user.email '<address>'", { cause });
  }
};

// Fails unless a push to the origin of `path` goes to the repository that a run reads there and opens its pull request in. Git can take other addresses for
// a push, also several, such as for a mirror. The settings of SSH can give a host another name there.
const sameHost = async (one, other) => {
  const real = async (host) => host === "ssh.github.com" ? "github.com" : /^hostname (.+)$/m.exec((await call("ssh", ["-G", host])).stdout ?? "")?.[1].replace(/^ssh\.(?=github\.com$)/, "") ?? host;
  return !one || !other || one === other || await real(one) === await real(other); // a folder has none
};
export const checkPushAddress = async (path) => {
  const home = await addressOf(path);
  const all = (await git(path, ["remote", "get-url", "--push", "--all", "origin"], 2))?.split("\n").filter(Boolean) ?? [];
  for (const address of all) if (nameOf(address).toLowerCase() === nameOf(home).toLowerCase() && await sameHost(hostIn(address), hostIn(home))) return;
  if (all.length) throw Object.assign(new Error(forPeople(`A push from ${path} to its origin goes to ${all.join(" and ")}, and its pull request belongs to ${home}`)),
    { advice: "Remove the setting remote.origin.pushurl there, or the pushInsteadOf that changes the address" });
};

// The repository of each origin as the run `id` has begun with it, by the folder that all worktrees of a checkout share. While the run waits, a person can point
// the checkout to a fork.
const originsOf = (id) => T3.store.entry(`origins/${id}`, Schema.Record(Schema.String, Schema.String));
export const forgetOrigins = (id) => originsOf(id).delete;
const placeOf = async (path) => {
  const address = await addressOf(path);
  return { common: await commonOf(path), host: hostIn(address) ?? "", name: nameOf(address) };
};
const keepOrigins = (id, paths) => Effect.gen(function* () {
  const places = (yield* tryPromise(() => Promise.all(paths.map((path) => placeOf(path).catch(() => null))))).filter(Boolean); // the look at a push says what is wrong
  yield* originsOf(id).update((prior) => ({ ...Object.fromEntries(places.map(({ common, host, name }) => [common, `${host}/${name}`])), ...Option.getOrNull(prior) }));
});
export const checkOrigin = (id, path) => Effect.gen(function* () {
  const all = Option.getOrNull(yield* originsOf(id).get);
  if (!all) return;
  const { common, host, name } = yield* tryPromise(() => placeOf(path));
  const known = all[common];
  if (known === undefined) return;
  const [was, ...rest] = known.split("/");
  if (rest.join("/").toLowerCase() !== name.toLowerCase() || !(yield* tryPromise(() => sameHost(was, host))))
    return yield* Effect.fail(withAdvice(`The origin of ${path} was ${known.replace(/^\//, "")} when the run began, and is ${host && `${host}/`}${name} now`, "Point it there again with git remote set-url origin"));
});

// Whether a push from `path` to its origin gets as far as a dry run can show. The origin has to answer, take the
// credentials and let the account write. The pre-push hook of this machine has to agree. Nothing is sent, so the
// protection of a branch and the hooks of the server show only at a real push. The dry run gets the time of a real push,
// since a hook may run tests.
const REF = "refs/heads/t3-workflows/access-check";
const SECONDS = 600;
export const checkPush = async (path, tries = 1) => {
  const { code, stderr } = await call("sh", ["-c", 'exec timeout --verbose --kill-after=10 "$@"', "sh",
    String(SECONDS), "git", "push", "--dry-run", "--no-follow-tags", "origin", `HEAD:${REF}`],
  { cwd: path, timeout: 0, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } });
  if (code === 0) return checkPushAddress(path);
  const lines = stderr.split("\n").filter((line) => line.trim());
  if (code === 124 || code === 137) throw new Error(`A push from ${path} to its origin takes longer than the ${SECONDS} seconds a run gives it, its pre-push hook included`);
  // Git says of a failure of SSH no more than that it could not read.
  const ssh = lines.find((line) => /^(?:ssh: |kex_|Connection |[^\s:]+@[^\s:]+: Permission denied)/.test(line));
  const said = ssh ?? lines.find((line) => /^(?:fatal|remote): | ! \[/.test(line));
  const pause = pauseAfter(tries, said);
  if (pause !== undefined) return delay(pause).then(() => checkPush(path, tries + 1));
  // Git says no more than this after a hook that refused.
  if (!said && lines.at(-1)?.startsWith("error: failed to push some refs"))
    throw new Error(`The pre-push hook of ${path} refuses a push to its origin: ${lines.slice(-4, -1).join(" · ") || "it gave no reason"}`);
  const help = !ssh && said?.includes("github.com") ? ". `gh auth setup-git` gives Git the account of gh" : "";
  throw new Error(`Git cannot push from ${path} to its origin: ${said ?? lines.at(-1) ?? code}${attempts(tries)}${help}`);
};

// Each repository of `paths` takes a commit and, with `pushes`, a push. `run`: the id of the one that pushes there later (`checkOrigin`).
export const accessOf = (paths, { pushes, run } = {}) => Effect.gen(function* () {
  const known = pushes && run;
  if (known) yield* keepOrigins(run, paths);
  const said = yield* tryPromise(() => accessTo(paths, pushes));
  if (known) for (const path of paths) yield* checkOrigin(run, path); // a hook of the push can take long
  return said;
});
const accessTo = async (paths, pushes) => {
  const authors = await Promise.all(paths.map(authorIn));
  if (pushes) await Promise.all(paths.map((path) => checkPush(path)));
  return forPeople(authors.length ? `commits by ${[...new Set(authors)].join(", ")}` : "its programs are there");
};
export const hostOf = (paths, { pushes, run, ...needs }) =>
  Effect.andThen(tryPromise(() => checkPrograms(needs)), accessOf(paths, { pushes, run }));
