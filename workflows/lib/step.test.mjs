// The text a step's result is stored and shown as, and that it is read back as it was (lib/step.mjs):
// `node lib/step.test.mjs`.
import assert from "node:assert/strict";
import { fakeStart, records, replay } from "./test-runtime.mjs";

const { fromText, toText, step, READ_RETRY } = await import("./step.mjs");

assert.equal(
  toText({ outcome: "passed: 9/10", body: "# A\n\n  b", repos: [{ repo: "root", pull: null }, { repo: "web", pull: 3 }], log: [] }),
  ["outcome: passed: 9/10", "body: |", "  # A", "  ", "    b", "repos:", "  - repo: root", "    pull: null", "  - repo: web", "    pull: 3", "log: []"].join("\n"),
);

const texts = ["", " ", "a", " a", "a ", "|", "-", "- a", "a: b", "a:", '"a"', '"a": b', "5", "true", "null", "[]", "{}", "a\nb", "\n", "a\n", "\n- a\n  b: c\n\n", "|\n|", "é: ж", "a\r\nb", "\t", "# a", "https://o/name"];
const values = [...texts, 0, -1.5, true, false, null, [], {}, [[]], [["a", ["- b"]], {}], { a: { b: { c: "d\ne" } } }];
for (const value of [...values, values, ...values.map((v) => [v, v]), ...values.map((v) => ({ a: v, b: v })), Object.fromEntries(texts.map((t, i) => [t, values[i]]))])
  assert.deepEqual(fromText(toText(value)), value, toText(value));

// A fake engine sees the raw failure and owns the retry. The wrapper only encodes successful values.
const returns = Schema.Struct({ title: Schema.String });
const retry = { ...READ_RETRY, schedule: "test schedule" };
const value = { title: "available" };
const { step: native } = T3;
const attempts = [];
const attempt = (body) => Effect.promise(async () => {
  for (let n = 0; ; n++) {
    try {
      attempts.push(n);
      return await body.run();
    } catch (cause) {
      if (n >= retry.times) throw cause;
    }
  }
});
const engine = (run) => (name, options, body) => {
  assert.equal(options.retry, name === "write" ? undefined : retry);
  return run(name, options, options.retry ? attempt(body) : body);
};
T3.step = Object.assign(engine(native), { try: engine(native.try) });
for (const read of [step, step.try]) {
  const body = Effect.sync(() => {
    if (attempts.length === 1) throw Error("temporarily unavailable");
    return value;
  });
  const result = await read("read", { returns, retry }, body).run();
  assert.deepEqual(result, read === step ? value : { outcome: "done", value });
  assert.deepEqual(attempts.splice(0), [0, 1]);
}
const offline = Effect.fail(Error("offline"));
assert.deepEqual(await step.try("write", { returns }, offline).run(), { outcome: "failed", reason: "offline" });
assert.deepEqual(await step.try("read", { returns, retry }, offline).run(), { outcome: "failed", reason: "offline" });
assert.deepEqual(attempts, [0, 1]);

const history = replay();
const saved = T3.store.entry("trial", Schema.Json);
const original = { nested: ["accepted"] };
await saved.set(original).run();
original.nested.push("later");
(await saved.get.run()).value.nested.length = 0;
await assert.rejects(T3.store.transaction(Effect.andThen(saved.set({}), offline)).run(), /offline/);
assert.deepEqual((await saved.get.run()).value, { nested: ["accepted"] });
const first = await history.run(T3.step("one", {}, Effect.succeed(original)));
first.nested.length = 0;
assert.deepEqual(await history.run(T3.step("one", {}, offline)), original);
await assert.rejects(history.run(Effect.all([T3.step("one", {}, offline), T3.step("one", {}, offline)])), /duplicate step one/);

// A pause leaves the completed step journalled. Resuming reads the shared store again.
if (process.env.T3_TEST_EFFECT) {
  const entry = T3.store.entry("work/one", returns);
  const resume = () => history.run(Effect.gen(function* () {
    yield* step("save", { returns: Schema.Void }, entry.set(value));
    return yield* step("read", { returns }, Effect.map(entry.get, (row) => row.value));
  }));
  await assert.rejects(entry.set({}).run(), /title/);
  await assert.rejects(history.run(Effect.andThen(step("save", { returns: Schema.Void }, entry.set(value)), offline)), /offline/);
  await assert.rejects(entry.update(() => ({})).run(), /title/);
  assert.deepEqual((await entry.get.run()).value, value);
  records.set("work/one", {});
  await assert.rejects(resume(), /title/);
  await assert.rejects(T3.store.entries("work/", returns).run(), /title/);
  records.set("work/one", value);
  assert.deepEqual(await resume(), value);

  // Replay the decoded reply or the rejection, never the raw submission.
  const { milestoneResult } = await import("./program-keys.mjs");
  const { UNREVIEWED } = await import("./plan-review.mjs");
  const plan = { done: false, title: "Export", task: "Export CSV", note: "" };
  const submissions = [{ ...plan, replies: [] }, plan, { done: true, note: "Done", coverage: [] }];
  const agent = history.agent(() => ({ outcome: "done", value: submissions.shift() ?? assert.fail("repeated submission") }));
  const reply = (name) => history.run(agent.try(name, { returns: milestoneResult(false, UNREVIEWED) }));
  const early = await reply("unreviewed");
  assert.equal(early.outcome, "failed");
  assert.match(early.reason, /excess property.*"replies"/s);
  assert.deepEqual(await reply("unreviewed"), early);
  assert.deepEqual((await reply("plan")).value, plan);
  const rejected = await reply("complete");
  assert.equal(rejected.outcome, "failed");
  assert.match(rejected.reason, /^the agent's result did not fit: .*coverage/s);
  assert.deepEqual(await reply("complete"), rejected);

  const launched = [];
  const start = fakeStart((_, payload) => launched.push(payload));
  const child = { name: "review-loop" };
  await assert.rejects(start(child, { task: "Export" }).run(), /project/);
  await start(child, { project: "/o/app", task: "Export", ignored: true }).run();
  assert.deepEqual(launched, [{ project: "/o/app", task: "Export" }]);
}
