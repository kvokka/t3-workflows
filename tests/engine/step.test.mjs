// A step's result: the text it is stored and shown as, read back as it was, and what a replay does with it. Also where
// the played engine of these tests holds to T3's own rules.
import assert from "node:assert/strict";
import { test } from "node:test";
import { fakeStart, records, replay } from "../support/runtime.mjs";

const { forPerson, fromText, toText, step, READ_RETRY, withAdvice } = await import("../../workflows/src/engine/step.mjs");
const returns = Schema.Struct({ title: Schema.String });
const retry = { ...READ_RETRY, schedule: "test schedule" };
const value = { title: "available" };
const { step: native } = T3;
const attempts = [];
const attempt = (body) => Effect.promise(async () => {
  for (let n = 0; ; n++) {
    try {
      attempts.push(n);
      return await body.exit();
    } catch (cause) {
      if (n >= retry.times) throw cause;
    }
  }
});
const engine = (run) => (name, options, body) => {
  assert.equal(options.retry, name === "write" ? undefined : retry);
  return run(name, options, options.retry ? attempt(body) : body);
};
const offline = Effect.fail(Error("offline"));

test("a result that is no text is stored as indented text", () => {
  assert.equal(
    toText({ outcome: "passed: 9/10", body: "# A\n\n  b", repos: [{ repo: "root", pull: null }, { repo: "web", pull: 3 }], log: [] }),
    ["outcome: passed: 9/10", "body: |", "  # A", "  ", "    b", "repos:", "  - repo: root", "    pull: null", "  - repo: web", "    pull: 3", "log: []"].join("\n"),
  );
});

test("every value is read back from its text as it was", () => {
  const texts = ["", " ", "a", " a", "a ", "|", "-", "- a", "a: b", "a:", '"a"', '"a": b', "5", "true", "null", "[]", "{}", "a\nb", "\n", "a\n", "\n- a\n  b: c\n\n", "|\n|", "é: ж", "a\r\nb", "\t", "# a", "https://o/name"];
  const values = [...texts, 0, -1.5, true, false, null, [], {}, [[]], [["a", ["- b"]], {}], { a: { b: { c: "d\ne" } } }];
  for (const value of [...values, values, ...values.map((v) => [v, v]), ...values.map((v) => ({ a: v, b: v })), Object.fromEntries(texts.map((t, i) => [t, values[i]]))])
    assert.deepEqual(fromText(toText(value)), value, toText(value));
});

test("the engine sees the raw failure of a read and owns the retry, and the wrapper encodes only a value that succeeded", async () => {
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
  assert.deepEqual(await step.try("write", { returns }, offline).run(), { outcome: "failed", reason: "offline" });
  assert.deepEqual(await step.try("read", { returns, retry }, offline).run(), { outcome: "failed", reason: "offline" });
  assert.deepEqual(attempts, [0, 1]);
});

test("the fake Effect and step keep T3's line between a failure and a defect, and run a list in order", async () => {
  const defect = Effect.sync(() => { throw Error("defect"); });
  const rescued = (effect) => Effect.catch(effect, () => Effect.succeed("caught")).run();
  assert.equal(await rescued(offline), "caught");
  assert.equal(await rescued(Effect.mapError(offline, () => Error("mapped"))), "caught");
  for (const uncaught of [defect, Effect.promise(() => Promise.reject(Error("defect"))), Effect.orDie(offline), Effect.gen(function* () { yield* Effect.void; throw Error("defect"); })])
    await assert.rejects(rescued(uncaught), /defect|offline/);
  assert.equal(await rescued(native("defect", {}, defect)), "caught");
  assert.deepEqual(await native.try("defect", {}, defect).run(), { outcome: "failed", reason: "defect" });
  await assert.rejects(native.try("fixture", {}, Effect.sync(() => assert.fail("fixture"))).run(), /fixture/);
  const order = [];
  const job = (n) => Effect.promise(async () => { order.push(n); await null; order.push(-n); });
  await Effect.all([job(1), job(2)]).run();
  await Effect.all([job(3), job(4)], { concurrency: 2 }).run();
  assert.deepEqual(order, [1, -1, 2, -2, 3, 4, -3, -4]);
});

test("the fake store refuses a field its entry's schema lacks, which T3 would drop unseen", async () => {
  const narrow = T3.store.entry("narrow", Schema.Struct({ title: Schema.String }));
  await assert.rejects(async () => narrow.set({ title: "kept", extra: "lost" }).run(), /extra/);
  assert.equal(await narrow.get.run(), null);
});

test("the fake store hands out copies and rolls a failed transaction back, and the fake journal replays a settled step and refuses a second one of its name", async () => {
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
  assert.deepEqual(await history.run(T3.step("one", {}, offline)), { nested: ["accepted", "later"] });
  await assert.rejects(history.run(Effect.all([T3.step("one", {}, offline), T3.step("one", {}, offline)])), /duplicate step one/);
});

test("a step that can ask a person repeats a failed read once itself, returns the second failure, and pauses at once for the person", async () => {
  const history = replay();
  for (const [name, fails, options, tries, ended] of [
    ["once", 1, { retry }, 2, { outcome: "done", value }],
    ["twice", 2, { retry }, 2, { outcome: "failed", reason: "offline 2" }],
    ["write", 1, {}, 1, { outcome: "failed", reason: "offline 1" }],
  ]) for (const ends of [Effect.fail, (cause) => Effect.sync(() => { throw cause; })]) {
    let tried = 0;
    const id = `${name}-${ends === Effect.fail}`;
    const read = () => history.run(step.try(id, { returns, asks: true, ...options }, Effect.gen(function* () {
      if (++tried <= fails) return yield* ends(Error(`offline ${tried}`));
      return value;
    })));
    assert.deepEqual([await read(), await read(), tried], [ended, ended, tries], id);
  }
  let asked = 0;
  await assert.rejects(history.run(step.try("advised", { returns, asks: true, retry }, Effect.fail(withAdvice("The branch moved", "Move it back")))), /^Error: The branch moved\. Move it back, then resume the run$/);
  assert.ok(!history.journal.has("advised"));
  await assert.rejects(history.run(step.try("person", { returns, asks: true, retry }, Effect.gen(function* () {
    asked++;
    return yield* Effect.fail(forPerson(Error("Move it")));
  }))), /Move it/);
  assert.deepEqual([asked, history.journal.has("person")], [1, false]);
});

test("a pause leaves the completed step journalled, and a resume reads the shared store again", async () => {
  const history = replay();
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
});

test("an agent's reply is replayed decoded, or as its rejection, never as the raw submission", async () => {
  const history = replay();
  const { milestoneResult } = await import("../../workflows/src/program/keys.mjs");
  const { UNREVIEWED } = await import("../../workflows/src/planning/review.mjs");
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
});

test("a started child gets the payload its workflow accepts, and none it refuses", async () => {
  const launched = [];
  const start = fakeStart((_, payload) => launched.push(payload));
  const child = { name: "review-loop" };
  const under = { key: "w1/a" };
  await assert.rejects(start(child, { task: "Export" }, under).run(), /project/);
  await assert.rejects(start(child, { project: "/o/app", task: "Export", reviewz: 4 }, under).run(), /unknown field reviewz/);
  await start(child, { project: "/o/app", task: "Export" }, under).run();
  assert.deepEqual(launched, [{ project: "/o/app", task: "Export" }]);
});
