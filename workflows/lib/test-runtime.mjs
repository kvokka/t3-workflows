// T3's globals for the workflow tests. An effect runs only when yielded or when the test calls run().
import childProcess, { execFileSync } from "node:child_process";
import { createRequire, syncBuiltinESMExports } from "node:module";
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

// Agent fixtures have finished all background work unless a scenario supplies a live thread.
export const threadShow = (file, args) =>
  file === "t3" && args[0] === "thread" && args[1] === "show" && ["--json --messages 0", "--json --messages 20"].includes(args.slice(3).join(" "));
const { execFile } = childProcess;
mock.method(childProcess, "execFile", (file, args, options, done) => {
  if (!threadShow(file, args)) return execFile(file, args, options, done);
  const thread = { threadId: args[2], status: "completed", activeRunId: null, pendingBackgroundTasks: [] };
  done(null, JSON.stringify({ thread }), "");
});
syncBuiltinESMExports();

// Allow local Git and the workflow's locked commands in temporary projects.
export const projectCommand = (file, args) =>
  file === "git" || (file === "sh" && args[0] === "-c" && args[1].includes("exec timeout "));

const effect = (body) => ({
  run: async () => body(),
  *[Symbol.iterator]() { return yield this; },
});
const succeed = (value) => effect(() => value);
const map = (one, f) => effect(() => one.run().then(f));
const flatMap = (one, f) => effect(() => one.run().then((value) => f(value).run()));
const mapError = (one, f) => effect(() => one.run().catch((error) => { throw f(error); }));
const attempt = (op) => mapError(effect(op.try), op.catch);
globalThis.Effect = {
  gen: (body) => effect(async () => {
    const it = body();
    let next = it.next();
    // As in Effect, a failure is not thrown into the generator: a `try` around a `yield*` never catches it.
    while (!next.done) next = it.next(await next.value.run());
    return next.value;
  }),
  succeed, map, flatMap, mapError,
  cached: (one) => effect(() => {
    let shared;
    return effect(() => shared ??= one.run());
  }),
  sync: effect,
  promise: effect,
  try: attempt,
  tryPromise: attempt,
  void: succeed(),
  fail: (error) => effect(() => { throw error; }),
  all: (list, { concurrency } = {}) => effect(async () => {
    if (!Number.isInteger(concurrency)) return Promise.all(list.map((one) => one.run()));
    const jobs = list.entries();
    const results = [];
    await Promise.all(Array.from({ length: concurrency }, async () => {
      for (const [i, one] of jobs) results[i] = await one.run();
    }));
    return results;
  }),
  ensuring: (one, last) => effect(() => one.run().finally(() => last.run())),
  tap: (one, f) => flatMap(one, (value) => map(f(value), () => value)),
  andThen: (one, next) => flatMap(one, () => next),
  as: (one, value) => map(one, () => value),
  asVoid: (one) => map(one, () => undefined),
  orDie: (one) => one,
  catch: (one, f) => effect(() => one.run().catch((error) => f(error).run())),
  orElseSucceed: (one, f) => effect(() => one.run().catch(f)),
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

// Contract runs load the same Schema codecs as T3, only in the isolated test process.
let storeCodec = () => ({ encode: structuredClone, decode: structuredClone });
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
    encodeEffect: (codec) => (value) => effect(() => real.encodeSync(codec)(value)),
    decodeEffect: (codec) => (value) => effect(() => real.decodeSync(codec)(value)),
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

// Tests supply the sessions, runs and owner answers their scenario calls for.
export const fakeStep = (run) => Object.assign(run, {
  try: (name, options, body) => run(name, options, Effect.catch(
    Effect.map(body, (value) => ({ outcome: "done", value })),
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
    if (!journal.has(name)) journal.set(name, structuredClone(await body.run()));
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
      return await body.run();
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
export const fakeAge = (file, args, done) => {
  const stdin = {
    on: () => {},
    end: (data) => {
      if (file === "ssh-keygen") return done(null, Buffer.from("public"));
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
};
