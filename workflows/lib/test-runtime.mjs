// T3's globals for the workflow tests. An effect runs only when yielded or when the test calls run().
//
// How a test file is laid out (lib/ownership.test.mjs, lib/program-history.test.mjs, lib/epic.test.mjs):
// - First the setup, at the top level: `const { dir, repo, cleanup } = sandbox("<name>")` with `after(cleanup)` and the
//   repositories `repo("<name>", { files, origin })` (lib/test-repos.mjs); GitHub, `fakeGitHub(url)` (lib/test-github.mjs);
//   what T3 prints and what else a command answers (`commands`, below); the fakes of `T3.*`; and every
//   `await import()` of the code under test.
// - Then one `test("what it shows", async () => { ... })` per scenario, its body indented as usual. The name is the
//   behaviour, as a sentence: a reader of a red line knows what broke.
// - No top-level `await` after the first `test()`: a test starts while the module still loads, so setup between tests
//   races with them. What a scenario prepares for itself stands inside its test.
// Scenarios that build on each other's state: top-level tests run one at a time, in the order of the file. What a later
// one needs of an earlier one is a `let` or a `const` of the module that the earlier one fills. Such a scenario says so
// in its name ("a resume of that program ...", "... (on the rules above)") or is merged with the one it needs, so a red
// line shows which ones fell with it. Each scenario sets the switches it relies on (`T3.step`, `hub.on`) itself.
// A file holds at most 500 lines: split a longer one by group of scenarios into `<name>-<part>.test.mjs`, each part with
// the setup it needs. Setup that the parts share moves to `lib/test-<concern>.mjs` only when it is more than a few lines.
// A helper of one file stays in that file, and the answers of a scenario stay in its test: in `hub.on`, `commands.on`
// or the fake of `T3.*`. An assert of a fixture fails the test wherever it stands: no step or `Effect.catch` holds it.
import childProcess, { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { createRequire, syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { mock } from "node:test";
import assert from "node:assert/strict";

// The tests that run project CI use their own temporary HOME for the server's locks.
delete process.env.T3CODE_HOME;

export const assertReviewBrief = (brief) => {
  assert.match(brief, /Inspect code, diffs, tests.*logs.*worktree unchanged/s);
  assert.match(brief, /Never run tests.*targeted or filtered.*builds, lint, CI.*Never delegate or request such runs/s);
  assert.match(brief, /revision and scope.*missing, skipped or inconclusive evidence/s);
  assert.doesNotMatch(brief, /{{reviewPolicy}}|Run targeted tests only|filtered tests pass where cheap|^- `checks`:/m);
};

export const git = (cwd, ...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.org", ...args],
  { cwd, encoding: "utf8", stdio: "pipe" }).trim();

// The one stand-in for execFile. Only git, `tail` and the workflow's locked commands run for real, in the test's
// temporary repositories; `age` is played, and `mise` gives a project no environment. The test sets what answers the rest: `gh` (lib/test-github.mjs), a thread of
// `t3 thread show` (one not named has finished its work) and a run of `t3 workflow show`, each as the value or a function
// giving it, and `on(file, args, options)` for whatever else its scenario plays or watches: undefined lets a call go on.
// An answer is the text printed, a value printed as JSON, refused(), or a promise of one. With `sealed` set, `age`
// prints that many bytes in place of its envelope, and fails with none.
export const commands = { gh: null, threads: {}, runs: {}, on: null, sealed: undefined };
class Refusal {
  constructor(stderr, stdout) { Object.assign(this, { stderr, stdout }); }
}
export const refused = (stderr = "", stdout = "") => new Refusal(stderr, stdout);
export const threadShow = (file, args) =>
  file === "t3" && args[0] === "thread" && args[1] === "show" && ["--json --messages 0", "--json --messages 20"].includes(args.slice(3).join(" "));
export const projectCommand = (file, args) =>
  file === "git" || (file === "sh" && args[0] === "-c" && args[1].includes("exec timeout "));
const given = (table, id, args) => typeof table[id] === "function" ? table[id](args) : table[id];
const answer = (file, args, options) => {
  const own = commands.on?.(file, args, options);
  if (own !== undefined) return own;
  if (file === "gh" && commands.gh) return commands.gh(args, options);
  if (file === "mise" && !played(file)) return {};
  if (file !== "t3") return;
  const [what, verb, id] = args;
  if (what === "thread" && verb === "show" && (Object.hasOwn(commands.threads, id) || threadShow(file, args)))
    return { thread: given(commands.threads, id, args) ?? { threadId: id, status: "completed", activeRunId: null } };
  if (what === "workflow" && verb === "show" && Object.hasOwn(commands.runs, id)) return given(commands.runs, id, args);
};
// Any other command runs only as a script the test put on PATH, in its temporary folder: never the live `gh` or `t3`.
const TMP = tmpdir();
const played = (file) => process.env.PATH.split(delimiter).some((dir) => dir.startsWith(TMP) && existsSync(join(dir, file)));
const { execFile } = childProcess;
mock.method(childProcess, "execFile", (file, args, ...rest) => {
  const done = rest.pop();
  if (file === "age" || file === "ssh-keygen") return fakeAge(file, args, done);
  const reply = answer(file, args, rest[0] ?? {});
  const send = (reply) => reply instanceof Refusal ? done({ code: 1 }, reply.stdout, reply.stderr)
    : done(null, typeof reply === "string" ? reply : JSON.stringify(reply), "");
  if (reply instanceof Promise) return void reply.then(send);
  if (reply !== undefined) return send(reply);
  const real = projectCommand(file, args) || file === "tail" || played(file);
  assert.ok(real, `no answer for ${file} ${args.join(" ")}: see commands in lib/test-runtime.mjs`);
  return execFile(file, args, ...rest, done);
});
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
  orElseSucceed: (one, f) => caught(one, () => succeed(f())),
};

globalThis.Option = { isNone: (o) => o === null, isSome: (o) => o !== null, getOrNull: (o) => o?.value ?? null };
// Without Effect, check top-level fields and the workflow's own filters. Only String marks a text step.
const coders = {
  String: { ast: { _tag: "String" } },
  Struct: (fields) => ({ ast: {}, fields, check: (validate) => ({ fields, validate }) }),
  makeFilter: (validate) => validate,
  decodeSync: (schema) => (value, options) => {
    if (options?.onExcessProperty === "error" && Object.hasOwn(schema, "fields")) {
      for (const key of Object.keys(value))
        if (!Object.hasOwn(schema.fields, key)) throw new Error(`excess property "${key}"`);
    }
    if (Object.hasOwn(schema, "validate")) {
      const result = schema.validate(value);
      if (result !== true) throw new Error(result);
    }
    return value;
  },
  encodeEffect: () => succeed,
  decodeEffect: () => succeed,
};
globalThis.Schema = new Proxy(function () {}, { get: (_, name) => coders[name] ?? Schema, apply: () => Schema });

// As T3's codec does, the store drops a field its entry's schema lacks; without Effect, only at the top level.
const known = (schema) => (value) => {
  const kept = structuredClone(value);
  if (Object.hasOwn(schema, "fields") && kept && typeof kept === "object")
    for (const key of Object.keys(kept)) if (!Object.hasOwn(schema.fields, key)) delete kept[key];
  return kept;
};
let storeCodec = (schema) => ({ encode: known(schema), decode: known(schema) });
// Contract runs load the same Schema codecs as T3, only in the isolated test process.
if (process.env.T3_TEST_EFFECT) {
  const { Schema: real } = createRequire(process.env.T3_TEST_EFFECT + "/package.json")("effect");
  // Keep records as encoded JSON values so a test can seed or damage the store between passes.
  storeCodec = (schema) => {
    const codec = real.fromJsonString(real.toCodecJson(schema));
    const encode = real.encodeSync(codec);
    const decode = real.decodeSync(codec);
    return { encode: (value) => JSON.parse(encode(value)), decode: (value) => decode(JSON.stringify(value)) };
  };
  Schema = {
    ...real,
    encodeEffect: (codec) => (value) => attempt({ try: () => real.encodeSync(codec)(value), catch: (cause) => cause }),
    decodeEffect: (codec) => (value) => attempt({ try: () => real.decodeSync(codec)(value), catch: (cause) => cause }),
  };
}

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

// A child stub sees the payload its workflow accepts, before it writes any results.
export const fakeStart = (start) => (workflow, input, options) => effect(async () => {
  const { default: { payload } } = await import(`../${workflow.name}.mjs`);
  return start(workflow, Schema.decodeSync(payload)(input), options);
});

// Tests supply the sessions, runs and owner answers their scenario calls for. As in T3, what the body of a step throws
// is the step's failure, which `step.try` returns. A fixture's assertion is no part of the run: it escapes.
const settled = (body) => effect(() => body.exit().catch((cause) => {
  throw cause instanceof Failure || cause instanceof assert.AssertionError ? cause : new Failure(cause);
}));
export const fakeStep = (run) => Object.assign((name, options, body) => run(name, options, settled(body)), {
  try: (name, options, body) => run(name, options, caught(
    map(settled(body), (value) => ({ outcome: "done", value })),
    (error) => succeed({ outcome: "failed", reason: error.message }),
  )),
});
// Start each pass with a fresh name set. Only settled steps survive a restart.
export const replay = () => {
  const journal = new Map();
  const seen = new Set();
  const once = (name, _, body) => effect(async () => {
    assert.ok(!seen.has(name), `duplicate step ${name}`);
    seen.add(name);
    if (!journal.has(name)) journal.set(name, structuredClone(await body.exit()));
    return structuredClone(journal.get(name));
  });
  T3.step = fakeStep(once);
  const agent = (reply) => fakeAgent(reply, once);
  return { agent, journal, run: (body) => { seen.clear(); return body.run(); } };
};

export const records = new Map();
let pending = Promise.resolve();
const transaction = (body) => effect(() => {
  const result = pending.then(async () => {
    const before = structuredClone(records);
    try {
      return await body.exit();
    } catch (error) {
      records.clear();
      for (const [key, value] of before) records.set(key, value);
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
  step: fakeStep((_name, _options, body) => body),
  store: {
    transaction,
    entry: (key, schema) => {
      const { encode, decode } = storeCodec(schema);
      const read = () => records.has(key) ? { value: decode(records.get(key)) } : null;
      return {
        get: effect(read),
        update: (f) => effect(() => {
          const value = f(read());
          if (value === undefined) {
            records.delete(key);
            return null;
          }
          records.set(key, encode(value));
          return { value };
        }),
        set: (value) => effect(() => { records.set(key, encode(value)); }),
        delete: effect(() => { records.delete(key); }),
      };
    },
    entries: (prefix, schema) => effect(() => {
      const { decode } = storeCodec(schema);
      return [...records].filter(([key]) => key.startsWith(prefix))
        .map(([key, value]) => ({ key, value: decode(value) }));
    }),
  },
};

// Model the age pipes without consulting any host key. Only a token ever reaches the fake GitHub.
const envelopes = new Map();
function fakeAge(file, args, done) {
  const stdin = {
    on: () => {},
    end: (data) => {
      if (file === "ssh-keygen") return done(null, Buffer.from("public"));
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
