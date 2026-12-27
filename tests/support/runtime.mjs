// T3's globals for the workflow tests. An effect runs only when yielded or when the test calls run(). Schema is that of
// Effect, the release T3 runs on, so every reply, input, step result and store entry passes the codecs it passes there.
// How a test file is laid out: engineering/docs/tests.md.
import { AsyncLocalStorage } from "node:async_hooks";
import childProcess, { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync } from "node:fs";
import files from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { basename, delimiter, dirname, join } from "node:path";
import { afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import "./environment.mjs";
import { Schema as real } from "effect";
import { plainKey } from "../../workflows/src/engine/keys.mjs";

// Nothing of the person who runs the tests reaches them: not T3's data, their settings, their trusted users or a budget.
// Every test file has a home of its own, without anything in it, until its process ends.
for (const name of ["T3CODE_HOME", "T3CODE_THREAD_ID", "CODEX_HOME", "CLAUDE_CONFIG_DIR", "CI_BUDGET_SECONDS", "TEST_BUDGET_SECONDS", "GITHUB_TOKEN", "GH_TOKEN"]) delete process.env[name];
process.env.HOME = mkdtempSync(join(tmpdir(), "t3w-home-"));
process.env.XDG_CONFIG_HOME = join(process.env.HOME, ".config");
process.on("exit", (home => () => rmSync(home, { recursive: true, force: true }))(process.env.HOME));

export const assertReviewBrief = (brief) => {
  assert.match(brief, /Inspect code, diffs, tests.*logs.*worktree\s+unchanged/s);
  assert.match(brief, /Never run tests.*filtered.*builds, lint, CI.*never delegate or\s+request such runs/s);
  assert.match(brief, /revision and scope.*missing, skipped, or inconclusive/s);
  assert.doesNotMatch(brief, /{{reviewPolicy}}|Run targeted tests|pass filtered tests|^- `checks`:/m);
};

// Without a folder Git would work in the repository of these tests.
export const git = (cwd, ...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.org", ...args],
  { cwd: cwd || assert.fail(`git ${args.join(" ")} without a folder`), encoding: "utf8", stdio: "pipe" }).trim();

// The one stand-in for execFile. Only git, `tail` and the workflow's locked commands run for real, in the test's
// temporary repositories; `age` is played, and no Engineering Principles is installed. The test sets what answers the
// rest: `gh` (tests/support/github.mjs), a thread of `t3 thread show` and a run of `t3 workflow show`, each as the
// value or a function giving it. A thread not named has finished its work. `on(file, args, options)` is for whatever
// else its scenario plays or watches: undefined lets a call go on. An answer is the text printed, a value printed as
// JSON, refused(), or a promise of one. With `sealed` set, `age` prints that many bytes in place of its envelope, and
// fails with none. `bare`: Codex has no plugin. `token()`: that of the account `gh` is signed in with.
export const commands = { gh: null, token: () => "token", threads: {}, runs: {}, on: null, sealed: undefined, hooks: [], bare: false };
// The hook of Codex that keeps its reviews from writing (src/project/reader.mjs), as a person set it up.
export const readOnlyHook = { eventName: "preToolUse", enabled: true, trustStatus: "trusted", matcher: "*",
  command: `node '${join(import.meta.dirname, "../../workflows/bin/read-only.mjs")}'` };
// The hooks of Engineering Principles, one for each event it needs in Codex, as a person trusted them.
export const principlesHooks = ["sessionStart", "userPromptSubmit", "subagentStart", "preToolUse", "postToolUse", "stop"].map((eventName) =>
  ({ eventName, enabled: true, isManaged: false, trustStatus: "trusted", pluginId: "engineering-principles@o" }));
commands.hooks = [readOnlyHook, ...principlesHooks];
class Refusal {
  constructor(stderr, stdout, code) { Object.assign(this, { stderr, stdout, code }); }
}
export const refused = (stderr = "", stdout = "") => new Refusal(stderr, stdout, 1);
export const threadShow = (file, args) =>
  file === "t3" && args[0] === "thread" && args[1] === "show" && ["--json --messages 0", "--json --messages 20"].includes(args.slice(3).join(" "));
export const projectCommand = (file, args) =>
  file === "git" || (file === "sh" && args[0] === "-c" && args[1].includes("exec timeout "));
const given = (table, id, args) => typeof table[id] === "function" ? table[id](args) : table[id];
const answer = (file, args, options) => {
  if (file === "codex" && args[0] === "app-server" && !played(file)) return { id: 2, result: { data: [{ hooks: commands.hooks }] } };
  // Who gives Claude Code a plugin has it in Codex too, unless a script plays that one or `bare` says otherwise.
  if (file === "codex" && commands.bare) return { installed: [] };
  if (file === "codex" && !played(file)) {
    const said = commands.on?.("claude", args, options);
    const plugins = typeof said === "string" ? JSON.parse(said) : said;
    return Array.isArray(plugins)
      ? { installed: plugins.map(({ id, enabled, installPath }) => ({ pluginId: id, enabled, source: { path: installPath } })) }
      : plugins ?? new Refusal("", "", "ENOENT");
  }
  const own = commands.on?.(file, args, options);
  if (own !== undefined) return own;
  if (file === "gh" && commands.gh) return args[0] === "auth" ? commands.token() : commands.gh(args, options);
  if (["claude", "codex"].includes(file) && !played(file)) return new Refusal("", "", "ENOENT");
  if (file !== "t3") return;
  const [what, verb, id] = args;
  if (what === "thread" && verb === "show" && (Object.hasOwn(commands.threads, id) || threadShow(file, args))) {
    const thread = given(commands.threads, id, args) ?? { threadId: id, status: "completed", activeRunId: null };
    return thread instanceof Refusal ? thread : { thread: { updatedAt: new Date().toISOString(), ...thread } };
  }
  if (what !== "workflow" || verb !== "show") return;
  // A run also looks at itself. T3 has it at work, with the steps of its journal where the test keeps one (`replay`).
  const shown = Object.hasOwn(commands.runs, id) && given(commands.runs, id, args);
  const at = { runId: id, status: "running", endedAt: null };
  if (shown?.run || shown instanceof Refusal || (shown && !journalled)) return shown instanceof Refusal ? shown : { run: at, ...shown };
  if (!shown && !journalled && played(file)) return;
  return { run: at, ...shown, steps: journalled?.() ?? [] };
};
// T3 repeats a step with `retry` by itself, so such a step only reads. The name of the one whose body runs, if any.
const repeated = new AsyncLocalStorage();
const never = (what) => {
  const name = repeated.getStore();
  assert.ok(!name, `the step ${name} has retry and writes: ${what}`);
};
const WRITES = {
  git: /^(?:(?:add|commit|merge|switch|push(?! --dry-run))(?= )|stash (?!list))/,
  gh: /^(?:issue|pr) (?:create|comment|edit|close|reopen|ready)\b|\bmutation\b|(?:-X|--method) ?(?:POST|PATCH|PUT|DELETE)/,
  t3: /^(?:thread send|workflow (?:start|cancel|resume))\b/,
};
// What a repeated look may write into the store, since the last write alone counts.
const AGAIN = /^(?:background|checkouts|closed|comment-reads|origins|records|run-settings|scratch|looks|left)\//;
const rewritten = (key) => { if (!AGAIN.test(key)) never(`the store at ${key}`); };
const checkRepeat = (file, args) => {
  // A locked command follows its shell.
  const at = file === "sh" ? args.findIndex((arg, i) => i > 3 && ["git", "gh"].includes(arg)) : -1;
  if (at > 0) [file, args] = [args[at], args.slice(at + 1)];
  const line = args.join(" ");
  if (WRITES[file]?.test(line)) never(`${file} ${line.slice(0, 80)}`);
};
// A Git command that reads or changes the registrations of the worktrees goes under their lock (src/git/registry.mjs).
// Only one that reads them may share it.
const REGISTRATIONS = /^git (?:worktree|switch|fetch)\b/, READS = /^git (?:worktree list|switch|fetch)\b/;
const checkLock = (file, args) => {
  const words = [file, ...args];
  const at = words.findIndex((word, i) => word === "git" && REGISTRATIONS.test(`git ${words[i + 1]} ${words[i + 2]}`));
  const commands = [at < 0 ? [] : [words.slice(0, at), words.slice(at).join(" ")]];
  // What a shell runs: the lines of a script that makes a worktree.
  for (const line of file === "sh" ? args.filter((arg) => arg.includes("\n")).join("\n").split("\n") : []) {
    const command = line.search(/\bgit (?:worktree|switch|fetch)\b/);
    if (command >= 0) commands.push([line.slice(0, command).split(" "), line.slice(command)]);
  }
  // The shell of a command with a check takes that lock itself, before the check.
  const [, shared] = /; flock (--shared )?9$/m.exec(file === "sh" ? args[1] : "") ?? [null, null];
  for (const [before, command] of commands.filter((each) => each.length)) {
    assert.ok(before.includes("flock") || shared !== null, `no lock for ${command.slice(0, 80)}`);
    assert.ok(READS.test(command) || !(before.includes("--shared") || shared), `a shared lock for ${command.slice(0, 80)}`);
  }
};
// Any other command runs only as a script the test put on PATH, in its temporary folder: never the live `gh` or `t3`.
const TMP = realpathSync(tmpdir());
const played = (file) => file.startsWith(TMP) || process.env.PATH.split(delimiter).some((dir) => dir.startsWith(TMP) && existsSync(join(dir, file)));
// A run looks at the programs of its machine before it starts (src/project/programs.mjs): the help of `gh` and `t3` as far
// as it reads it. Those four are absent where the PATH of a test has none, and a script the test put there is its own.
const HELP = { gh: "blockedBy parent subIssues", t3: "--messages --json" };
const lookedAt = (file, args) => {
  if (![...Object.keys(HELP), "age", "ssh-keygen"].includes(file) || played(file)) return;
  if (!process.env.PATH.split(delimiter).some((dir) => existsSync(join(dir, file)))) return new Refusal("", "", "ENOENT");
  return args.at(-1) === "--help" ? HELP[file] : undefined;
};
// The rest of those programs are real. They stay the same while the tests run, so each one answers once for a PATH.
const TRIED = ["git merge-tree -h", "tail -c 1 /dev/null", "flock -n -E 100 --version", "timeout --verbose --kill-after=1 5 true"];
const tried = new Map();
// The product asks Git for the origin of a checkout with nearly each call of GitHub. The answer comes from the settings of
// the repository and of the person, as the tests write them, so the same settings give it once.
const settingsAt = (cwd) => {
  const own = join(cwd, ".git");
  const shared = statSync(own, { throwIfNoEntry: false })?.isFile() ? join(/^gitdir: (.+)$/m.exec(readFileSync(own, "utf8"))[1], "../..") : own;
  const files = [join(shared, "config"), process.env.GIT_CONFIG_GLOBAL];
  return files.every((file) => file && existsSync(file)) ? [cwd, ...files.map((file) => readFileSync(file, "utf8"))].join("\0") : undefined;
};
// The same for the hook of reviews. A run asks it about two calls of a tool before each session that only reads, and it
// answers the same for the same words.
const askHook = (args, rest, done) => ({ stdin: { on: () => {}, end: (input) => {
  const known = `${args[1]} ${input}`;
  if (tried.has(known)) return done(...tried.get(known));
  execFile("sh", args, ...rest, (...said) => { tried.set(known, said); done(...said); }).stdin.end(input);
} } });
const { execFile } = childProcess;
mock.method(childProcess, "execFile", (file, args, ...rest) => {
  // Node keeps each call of a mock with all it was given. A process that grows takes longer to start another one.
  childProcess.execFile.mock.resetCalls();
  const done = rest.pop();
  checkRepeat(file, args);
  checkLock(file, args);
  // A test of GitHub alone names a checkout that is not there: `/o/shop` stands for one of `o/shop`.
  if (file === "git" && args.join(" ") === "remote get-url origin" && !existsSync(rest[0].cwd)) return done(null, `${rest[0].cwd}.git\n`, "");
  const seen = lookedAt(file, args);
  if (seen === undefined && ["age", "ssh-keygen"].includes(file) && !played(file)) return fakeAge(file, args, done);
  if (file === "sh" && args[1]?.endsWith("/read-only.mjs'")) return askHook(args, rest, done);
  const own = file === "git" && args.at(-1) === "-h";
  const reply = seen ?? (own ? undefined : answer(file, args, rest[0] ?? {}));
  const send = (reply) => reply instanceof Refusal ? done({ code: reply.code }, reply.stdout, reply.stderr)
    : done(null, typeof reply === "string" ? reply : JSON.stringify(reply), "");
  const child = { stdin: { on: () => {}, write: () => {}, end: () => {} } };
  const line = [file, ...args].join(" ");
  const known = reply !== undefined || played(file) ? undefined
    : TRIED.includes(line) ? `${process.env.PATH} ${file}` : line === "git remote get-url origin" ? settingsAt(rest[0].cwd) : undefined;
  if (known !== undefined) {
    if (tried.has(known)) return done(...tried.get(known)), child;
    return execFile(file, args, ...rest, (...said) => { tried.set(known, said); done(...said); });
  }
  if (reply instanceof Promise) return reply.then(send), child;
  if (reply !== undefined) return send(reply), child;
  const real = own || projectCommand(file, args) || ["tail", "flock", "timeout"].includes(file) || played(file) ||
    (file === "python3" && args[1]?.startsWith(TMP));
  assert.ok(real, `no answer for ${file} ${args.join(" ")}: see commands in tests/support/runtime.mjs`);
  return execFile(file, args, ...rest, done);
});

// What T3 found out about the instances it brings along, as it keeps it in `caches/<instance>.json`: both clients are
// there and signed in. A test finds it without such a file in its own T3CODE_HOME, and `catalogs` empty plays a server
// that has not looked yet.
const offered = (option, slug, efforts, more) => ({
  slug, name: slug, isCustom: false, ...more,
  capabilities: { optionDescriptors: efforts.length ? [{ id: option, label: "Reasoning", type: "select", options: efforts.map((id) => ({ id, label: id })) }] : [] },
});
const provider = (instanceId, models) => ({
  instanceId, driver: instanceId, enabled: true, installed: true, version: "9.0.0", status: "ready",
  auth: { status: "authenticated" }, checkedAt: "2026-01-02T03:04:05.000Z", models, slashCommands: [], skills: [],
});
const CLAUDE = ["low", "medium", "high", "xhigh", "max", "ultrathink"];
const CODEX = ["low", "medium", "high", "xhigh", "max"];
export const catalogs = {
  claudeAgent: provider("claudeAgent", [
    offered("effort", "claude-opus-5-6", CLAUDE, { aliases: ["opus", "opus-5.6"] }),
    offered("effort", "claude-sonnet-5-6", CLAUDE, { aliases: ["sonnet", "sonnet-5.6"] }),
    offered("effort", "claude-haiku-5-5", CLAUDE, { aliases: ["haiku", "haiku-5.5"] }),
    offered("effort", "claude-haiku-4-5", [], { aliases: ["haiku-4.5"], isLegacy: true }),
  ]),
  codex: provider("codex", [
    offered("reasoningEffort", "gpt-6.3-astra", [...CODEX, "ultra"]),
    offered("reasoningEffort", "gpt-6.1-terra", [...CODEX, "ultra"]),
    offered("reasoningEffort", "gpt-6-luna", CODEX),
  ]),
};
const { readFile } = files;
mock.method(files, "readFile", (path, ...rest) => readFile(path, ...rest).catch((cause) => {
  const id = typeof path === "string" && basename(dirname(path)) === "caches" && basename(path, ".json");
  if (cause.code !== "ENOENT" || !id || !Object.hasOwn(catalogs, id)) throw cause;
  return JSON.stringify(catalogs[id]);
}));
syncBuiltinESMExports();

// An effect ends in a value, in a failure (Effect.fail, what a `try` caught) or in a defect (anything thrown, a
// rejected Effect.promise). As in Effect, only a failure is caught or mapped. A test calls run(), which rejects with
// either; a fake of the engine that runs an effect inside its own calls exit(), which keeps a failure a failure.
class Failure {
  constructor(error) { this.error = error; }
}
const raw = (cause) => cause instanceof Failure ? cause.error : cause;
const effect = (body) => ({
  exit: async () => body(),
  run() { return this.exit().catch((cause) => { throw raw(cause); }); },
  *[Symbol.iterator]() { return yield this; },
});
const succeed = (value) => effect(() => value);
const fail = (error) => effect(() => { throw new Failure(error); });
const map = (one, f) => effect(() => one.exit().then(f));
const flatMap = (one, f) => effect(() => one.exit().then((value) => f(value).exit()));
const caught = (one, f) => effect(() => one.exit().catch((cause) => {
  if (cause instanceof Failure) return f(cause.error).exit();
  throw cause;
}));
const attempt = (op) => effect(async () => {
  try {
    return await op.try();
  } catch (cause) {
    throw new Failure(op.catch(cause));
  }
});
globalThis.Effect = {
  gen: (body) => effect(async () => {
    const it = body();
    let next = it.next();
    // As in Effect, a failure is not thrown into the generator: a `try` around a `yield*` never catches it.
    while (!next.done) next = it.next(await next.value.exit());
    return next.value;
  }),
  succeed, fail, map, flatMap,
  mapError: (one, f) => caught(one, (error) => fail(f(error))),
  cached: (one) => effect(() => {
    let shared;
    return effect(() => shared ??= one.exit());
  }),
  sync: effect,
  promise: effect,
  try: attempt,
  tryPromise: attempt,
  void: succeed(),
  // In order, one at a time, unless `concurrency` says how many at once.
  all: (list, { concurrency = 1 } = {}) => effect(async () => {
    const jobs = list.entries();
    const results = [];
    const workers = Math.min(list.length, concurrency === "unbounded" ? list.length : concurrency);
    await Promise.all(Array.from({ length: workers }, async () => {
      for (const [i, one] of jobs) results[i] = await one.exit();
    }));
    return results;
  }),
  ensuring: (one, last) => effect(() => one.exit().finally(() => last.exit())),
  tap: (one, f) => flatMap(one, (value) => map(f(value), () => value)),
  andThen: (one, next) => flatMap(one, () => next),
  as: (one, value) => map(one, () => value),
  asVoid: (one) => map(one, () => undefined),
  orDie: (one) => effect(() => one.run()),
  catch: caught,
  // What a body throws in place of failing. An assertion of a fixture is no part of the run.
  catchDefect: (one, f) => effect(() => one.exit().catch((cause) => {
    if (cause instanceof Failure || cause instanceof assert.AssertionError) throw cause;
    return f(cause).exit();
  })),
  orElseSucceed: (one, f) => caught(one, () => succeed(f())),
  runPromise: (one) => one.run(),
};

globalThis.Option = { isNone: (o) => o === null, isSome: (o) => o !== null, getOrNull: (o) => o?.value ?? null };
// The codecs as effects of this runtime.
const coded = (run) => (value) => attempt({ try: () => run(value), catch: (cause) => cause });
globalThis.Schema = {
  ...real,
  encodeEffect: (codec) => coded(real.encodeSync(codec)),
  decodeEffect: (codec) => coded(real.decodeSync(codec)),
};
// T3's codec drops a field its entry's schema lacks, so such a write is lost unseen. The store here refuses it, and keeps
// records as encoded JSON values so that a test can seed or damage them between passes.
const closed = { onExcessProperty: "error" };
const storeCodec = (schema) => {
  const codec = real.fromJsonString(real.toCodecJson(schema));
  const encode = real.encodeSync(codec);
  const decode = real.decodeSync(codec);
  return { encode: (value) => JSON.parse(encode(value, closed)), decode: (value) => decode(JSON.stringify(value), closed) };
};

export const validate = (schema, value, options) => {
  try {
    Schema.decodeSync(schema)(value, options);
    return true;
  } catch (error) {
    return error.message;
  }
};

// The fixture supplies the final submission. An invalid one is an agent.try
// failure. Assertions and interruptions in the fixture must still escape.
export const fakeAgent = (reply, run = (_name, _options, body) => body) => ({
  try: (name, options) => run(name, options, effect(async () => {
    const result = await reply(name, options);
    if (result.outcome !== "done") return result;
    const thread = result.thread ?? options.thread ?? { threadId: name };
    try {
      const value = Schema.decodeSync(options.returns ?? Schema.String)(result.value, { onExcessProperty: "error" });
      return { outcome: "done", thread, value };
    } catch (error) {
      return { outcome: "failed", thread, reason: `the agent's result did not fit: ${error.message}` };
    }
  })),
});

// A child stub sees the payload its workflow accepts, before it writes any results. A test names a run by what it is for, and
// T3 has it under the key that the workflow made of that (src/engine/keys.mjs). So the stub gets the plain key, and
// `T3.runs` below gives the run under the other one, as T3 does. A row with `stranger` is of a run that somebody gave its key.
// `unique`: the key of the workflow, for a test of the keys themselves.
const keys = new Map();
export const fakeStart = (start) => (workflow, input, options) => effect(async () => {
  never(`start ${workflow.name}`);
  const { default: { payload } } = await import(`../../workflows/${workflow.name}.mjs`);
  const key = plainKey(options.key);
  keys.set(`${workflow.name} ${key}`, options.key);
  return start(workflow, Schema.decodeSync(payload)(input), { ...options, key, unique: options.key });
});
const runsUnder = (runs) => (filter = {}) => {
  const { keyPrefix } = filter;
  return map(runs(keyPrefix ? { ...filter, keyPrefix: plainKey(keyPrefix) } : filter), (rows) =>
    rows.map(({ stranger, ...row }) => ({ ...row, key: (!stranger && keys.get(`${row.workflow} ${row.key}`)) || row.key })));
};

// Tests supply the sessions, runs and owner answers their scenario calls for. As in T3, what the body of a step throws
// is the step's failure, which `step.try` returns. A fixture's assertion is no part of the run: it escapes.
const settled = (body) => effect(() => body.exit().catch((cause) => {
  throw cause instanceof Failure || cause instanceof assert.AssertionError ? cause : new Failure(cause);
}));
const watched = (name, options, body) => effect(() => repeated.run(options?.retry && name, () => settled(body).exit()));
export const fakeStep = (run) => Object.assign((name, options, body) => run(name, options, watched(name, options, body)), {
  try: (name, options, body) => run(name, options, caught(
    map(watched(name, options, body), (value) => ({ outcome: "done", value })),
    (error) => succeed({ outcome: "failed", reason: error.message }),
  )),
});
// `act` happens right before the step `name` begins.
export const beforeStep = (name, act) => {
  const { step } = T3;
  const watch = (go) => (at, ...rest) => effect(async () => {
    if (at === name) await act();
    return go(at, ...rest).exit();
  });
  T3.step = Object.assign(watch(step), { try: watch(step.try) });
};
// Start each pass with a fresh name set. Only settled steps survive a restart. T3 also lists the `sessions` it has started and the questions it has asked,
// each once, and the time at which each step `ended`.
let journalled;
afterEach(() => { journalled = undefined; }); // no other test finds the steps of this one
export const replay = () => {
  const journal = new Map();
  const seen = new Set();
  const sessions = new Set();
  const attempts = new Map(), ended = new Map();
  journalled = () => [...new Set([...journal.keys(), ...sessions, ...attempts.keys()])].map((name) =>
    ({ name, status: journal.has(name) ? "completed" : "running", attempts: attempts.get(name) ?? 1, endedAt: ended.get(name) ?? null }));
  const once = (name, _, body) => effect(async () => {
    assert.ok(!seen.has(name), `duplicate step ${name}`);
    seen.add(name);
    if (!journal.has(name)) {
      attempts.set(name, (attempts.get(name) ?? 0) + 1);
      journal.set(name, structuredClone(await body.exit()));
      ended.set(name, new Date().toISOString());
    }
    return structuredClone(journal.get(name));
  });
  T3.step = fakeStep(once);
  const agent = (reply) => fakeAgent(reply, (name, options, body) => effect(() => (sessions.add(name), once(name, options, body).exit())));
  const ask = (reply) => (name, spec) => effect(() => (sessions.add(name), once(name, {}, reply(name, spec)).exit()));
  return { agent, ask, journal, sessions, ended, step: T3.step, run: (body) => { seen.clear(); return body.run(); } };
};

export const records = new Map();
// What a person can put under a key that asks for `true`, and that is no consent: a refusal, and slips of other kinds.
export const NO_CONSENT = [false, "true", 1, null, { yes: true }];
// A new scenario begins with an empty store, and no run of the one before is known by its key.
const { clear } = records;
records.clear = () => { keys.clear(); clear.call(records); };
let pending = Promise.resolve();
const transaction = (body) => effect(() => {
  const result = pending.then(async () => {
    const before = structuredClone(records);
    try {
      return await body.exit();
    } catch (error) {
      records.clear();
      for (const [key, value] of before) Map.prototype.set.call(records, key, value); // a test can lose the reply to `set`
      throw error;
    }
  });
  pending = result.catch(() => {});
  return result;
});
globalThis.T3 = {
  workflow: (name, options, body) => ({ name, ...options, body }),
  title: () => Effect.void,
  tags: () => Effect.void,
  within: (_pool, _options, body) => body,
  sleep: () => Effect.void,
  step: fakeStep((_name, _options, body) => body),
  store: {
    transaction,
    entry: (key, schema) => {
      const { encode, decode } = storeCodec(schema);
      const read = () => records.has(key) ? { value: decode(records.get(key)) } : null;
      return {
        get: effect(read),
        update: (f) => effect(() => {
          rewritten(key);
          const value = f(read());
          if (value === undefined) {
            records.delete(key);
            return null;
          }
          records.set(key, encode(value));
          return { value };
        }),
        set: (value) => effect(() => { rewritten(key); records.set(key, encode(value)); }),
        delete: effect(() => { rewritten(key); records.delete(key); }),
      };
    },
    entries: (prefix, schema) => effect(() => {
      const { decode } = storeCodec(schema);
      return [...records].filter(([key]) => key.startsWith(prefix))
        .map(([key, value]) => ({ key, value: decode(value) }));
    }),
  },
};

const { patience } = await import("../../workflows/src/engine/network.mjs");
patience.pauses = [1, 1];

let runs;
Object.defineProperty(T3, "runs", { configurable: true, enumerable: true, get: () => runs, set: (value) => { runs = value && runsUnder(value); } });

// Model the age pipes without consulting any host key. Only a token ever reaches the fake GitHub.
const envelopes = new Map();
// The key at a path signs with a digest of its public half, so another key or another text does not verify.
const signature = (key, text) => createHash("sha256").update(`${key}\n${text}`).digest("base64");
const option = (args, name) => args[args.indexOf(name) + 1];
const publicOf = (path) => `public-${path.split("/").at(-1)}`;
export const signatureBy = (identity, text) => signature(publicOf(identity), text);
function keygen(args, text, done) {
  if (args[0] !== "-Y") return done(null, Buffer.from(publicOf(option(args, "-f"))));
  if (args[1] === "sign")
    return done(null, Buffer.from(`-----BEGIN SSH SIGNATURE-----\n${signature(publicOf(option(args, "-f")), text)}\n-----END SSH SIGNATURE-----\n`));
  const [, key] = readFileSync(option(args, "-f"), "utf8").trim().split(" ");
  const given = readFileSync(option(args, "-s"), "utf8").replace(/-----[^\n]+-----|\s/g, "");
  return given === signature(key, text) ? done(null, Buffer.from("")) : done(Object.assign(new Error("no"), { code: 255 }), Buffer.from(""));
}
function fakeAge(file, args, done) {
  const stdin = {
    on: () => {},
    end: (data) => {
      if (file === "ssh-keygen") return keygen(args, String(data), done);
      if (commands.sealed !== undefined) return done(commands.sealed ? null : new Error("no key"), Buffer.alloc(commands.sealed));
      if (args[0] === "-r") {
        const token = String(envelopes.size);
        envelopes.set(token, Buffer.from(data));
        return done(null, Buffer.from(token));
      }
      const text = envelopes.get(data.toString());
      done(text ? null : new Error("wrong key"), text);
    },
  };
  return { stdin };
}
