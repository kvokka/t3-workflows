// What a run needs of the machine it runs on. All of it is looked for before the first session: a program, an author or
// an access that is missing would otherwise show only after the sessions were paid for.
import { execFile } from "node:child_process";
import { tryPromise } from "../engine/step.mjs";
import { git } from "../git/read.mjs";

const REQUIREMENTS = "https://github.com/kvokka/t3-workflows/blob/main/docs/install.md#requirements";
const PROBE = `
  for name; do command -v "$name" > /dev/null || { echo "$name is not on the PATH of the T3 server" >&2; exit 1; }; done
  flock --version > /dev/null && exec timeout --verbose --kill-after=1 5 true`;

// The programs a run starts. `flock` and `timeout` are tried with the options the runs give them.
export const checkPrograms = ({ github, identity } = {}) => new Promise((done, fail) => {
  const names = ["git", "t3", "tail", "flock", "timeout", ...(github ? ["gh"] : []), ...(identity ? ["age"] : [])];
  execFile("sh", ["-c", PROBE, "sh", ...names], { timeout: 60_000 }, (error, stdout, stderr) => error
    ? fail(new Error(`${stderr.trim() || `Cannot look for the programs of a run: ${error.message}`}. The versions that work: ${REQUIREMENTS}`, { cause: error }))
    : done(names));
});

// Whom Git names as the author of a commit in `path`.
export const authorIn = async (path) => {
  try {
    return (await git(path, ["var", "GIT_COMMITTER_IDENT"])).replace(/ \d+ [+-]\d+\s*$/, "");
  } catch (cause) {
    if (cause.cause?.code !== 128) throw cause;
    throw new Error(`Git has no author for commits in ${path}. Set one with: git config --global user.name '<name>' && ` +
      "git config --global user.email '<address>'", { cause });
  }
};

// Whether a push from `path` to its origin would be let in. Nothing is sent, so the hooks that check what is pushed have
// nothing to check.
const REF = "refs/heads/t3-workflows/access-check";
export const checkPush = (path) => new Promise((done, fail) => {
  execFile("git", ["push", "--dry-run", "--no-verify", "--no-follow-tags", "origin", `HEAD:${REF}`],
    { cwd: path, timeout: 120_000, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } }, (error, _, stderr) => {
      if (!error) return done();
      const said = /^(?:fatal|error|remote): .*$/m.exec(stderr)?.[0] ?? error.message;
      const help = said.includes("github.com") ? ". `gh auth setup-git` gives Git the account of gh" : "";
      fail(new Error(`Git cannot push from ${path} to its origin: ${said}${help}`, { cause: error }));
    });
});

// Each repository of `paths` takes a commit and, with `pushes`, a push.
export const accessOf = (paths, { pushes } = {}) => tryPromise(async () => {
  const authors = await Promise.all(paths.map(authorIn));
  if (pushes) await Promise.all(paths.map(checkPush));
  return `commits by ${[...new Set(authors)].join(", ")}`;
});
export const hostOf = (paths, { pushes, ...needs }) =>
  Effect.andThen(tryPromise(() => checkPrograms(needs)), accessOf(paths, { pushes }));
