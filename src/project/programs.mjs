// The programs a run starts on its machine. Each has to answer a call that shows the interface the run needs, so a
// program is judged by what it can do and never by its number.
import { execFile } from "node:child_process";
import { forPeople } from "../engine/secrets.mjs";

// The versions the workflows were tried with. The guide lists them (docs/install.md), and every failure names them.
export const TESTED = {
  t3: "0.1.17",
  claude: "2.1.355",
  codex: "0.180.0",
  git: "2.56.1",
  flock: "2.41.3",
  timeout: "0.10.0",
  tail: "0.10.0",
  bun: "1.5.0",
  mise: "2026.12.20",
  gh: "2.103.2",
  age: "1.4.0",
  "ssh-keygen": "10.2p1",
};
const REQUIREMENTS = "https://github.com/kvokka/t3-workflows/blob/main/docs/install.md#requirements";

// How a program ends: `code` is a number, "ENOENT" without the program, or the signal that stopped it. Its messages go into
// errors, and so does the output of one that failed.
export const call = (file, args, { input, ...options } = {}) => new Promise((done) => {
  const shown = (text) => forPeople(String(text), options.env);
  const child = execFile(file, args, { timeout: 60_000, maxBuffer: 64 << 20, ...options }, (error, stdout, stderr) =>
    done({ code: error ? error.code ?? error.signal ?? 1 : 0, stdout: error ? shown(stdout) : stdout, stderr: shown(stderr) }));
  if (input === undefined) return;
  child.stdin.on("error", () => {}); // it ended before it read all: its exit code says why
  child.stdin.end(input);
});
export const lastLine = (text) => text.trim().split("\n").at(-1);

// OpenSSH prints its version through `ssh` alone.
const versionOf = async (name, { file = name, env } = {}) => {
  const { stdout, stderr } = await (name === "ssh-keygen" ? call("ssh", ["-V"]) : call(file, ["--version"], { env }));
  return /\d+(?:\.\w+)+/.exec(stdout || stderr)?.[0];
};
// The error for a program that a run can't use, with the version found here and the one tried. `from`: the `file` and
// `env` of a program that does not go by its name alone.
export const unusable = async (name, why, from) => new Error(
  `${name} ${await versionOf(name, from) ?? "of an unknown version"} ${why}. Tested with ${name} ${TESTED[name]}: ${REQUIREMENTS}`);
const missing = (name) => new Error(`${name} is not on the PATH of the T3 server. Tested with ${name} ${TESTED[name]}: ${REQUIREMENTS}`);

// The calls: with `names`, one that prints its usage, which has to list them. The others do what a run does and exit
// with 0. All work offline, in any folder and without an account.
const CALLS = {
  mise: { args: ["run", "--help"], names: ["--continue-on-error", "--quiet"] },
  // The youngest of what a run needs of Git. It prints the help of other commands inside a repository only.
  git: { args: ["merge-tree", "-h"], names: ["--write-tree"] },
  t3: { args: ["thread", "show", "--help"], names: ["--messages", "--json"] },
  tail: { args: ["-c", "1", "/dev/null"] },
  flock: { args: ["-n", "-E", "100", "--version"] },
  timeout: { args: ["--verbose", "--kill-after=1", "5", "true"] },
  bun: { args: ["--config=/dev/null", "--no-env-file", "--print", "1"] }, // as the first line of each program in bin/
  gh: { args: ["issue", "view", "--help"], names: ["blockedBy", "parent", "subIssues"] },
};
const tryOut = async (name) => {
  const { args, names } = CALLS[name];
  const { code, stdout, stderr } = await call(name, args);
  if (code === "ENOENT") throw missing(name);
  const lacks = names?.filter((word) => !(stdout + stderr).includes(word)) ?? [];
  if (lacks.length) throw await unusable(name, `does not know ${lacks.join(", ")} of \`${name} ${args.slice(0, -1).join(" ")}\``);
  if (!names && code !== 0) throw await unusable(name, `fails at \`${name} ${args.join(" ")}\`: ${lastLine(stderr) || code}`);
};

export const checkMise = () => tryOut("mise");

// The key that `commands.identity` names signs what a run writes on an issue, seals its input there and opens it for the
// run that goes on. All of it is tried, for `age` takes some kinds of SSH keys only and nobody is there to type a
// passphrase.
const SAMPLE = "t3-workflows";
export const LONGEST = 3000; // the characters of a signature that a comment has room for: an RSA key of 8,192 bits gives fewer
const tryKey = async (identity) => {
  const key = await call("ssh-keygen", ["-y", "-P", "", "-f", identity], { input: "" });
  if (key.code === "ENOENT") throw missing("ssh-keygen");
  if (key.code !== 0)
    throw await unusable("ssh-keygen", `cannot read ${identity}, the key of commands.identity, without a passphrase: ${lastLine(key.stderr) || key.code}`);
  const signed = await call("ssh-keygen", ["-Y", "sign", "-q", "-n", SAMPLE, "-f", identity], { input: SAMPLE });
  if (signed.code !== 0)
    throw await unusable("ssh-keygen", `cannot sign a text with ${identity}, the key of commands.identity: ${lastLine(signed.stderr) || signed.code}`);
  if (String(signed.stdout).length > LONGEST)
    throw new Error(`The signatures of ${identity}, the key of commands.identity, are too long for a comment on GitHub. Take an Ed25519 key, or an RSA key of at most 8,192 bits`);
  const sealed = await call("age", ["-r", String(key.stdout).trim()], { input: SAMPLE, encoding: "buffer" });
  if (sealed.code === "ENOENT") throw missing("age");
  const opened = sealed.code === 0 ? await call("age", ["-d", "-i", identity], { input: sealed.stdout }) : sealed;
  if (opened.code !== 0 || String(opened.stdout) !== SAMPLE)
    throw await unusable("age", `cannot seal and open a text with ${identity}, the key of commands.identity: ${opened.stderr.trim().split("\n")[0] || opened.code}`);
};

// Whatever a run lacks is told at once. `github`: whether it writes there, where alone it uses the key.
export const checkPrograms = async ({ github, identity } = {}) => {
  const names = ["git", "t3", "tail", "flock", "timeout", "bun", ...(github ? ["gh"] : [])];
  const keyed = github && identity;
  const looked = await Promise.allSettled([...names.map(tryOut), ...(keyed ? [tryKey(identity)] : [])]);
  const errors = looked.filter(({ status }) => status === "rejected").map(({ reason }) => reason.message);
  if (errors.length) throw new Error(errors.join(". "));
  return [...names, ...(keyed ? ["ssh-keygen", "age"] : [])];
};
