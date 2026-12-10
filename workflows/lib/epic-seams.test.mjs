// The seams of an epic (lib/epic-seams.mjs) built by sessions that answer at once, the order its pull requests merge in
// and the end its loops and its board give it, without T3: `node lib/epic-seams.test.mjs`.
import assert from "node:assert/strict";

// The few pieces of Effect and T3 the seams run on: an effect is a function that gives a promise.
const effect = (run) => ({ run, *[Symbol.iterator]() { return yield this; } });
const drive = async (body) => {
  const it = body();
  let next = it.next();
  while (!next.done) next = await next.value.run().then((v) => it.next(v), (e) => it.throw(e));
  return next.value;
};
const succeed = (value) => effect(async () => value);
globalThis.Effect = {
  gen: (body) => effect(() => drive(body)),
  succeed,
  void: succeed(),
  fail: (error) => effect(async () => { throw error; }),
  flatMap: (one, next) => effect(async () => next(await one.run()).run()),
  all: (list) => effect(() => Promise.all(list.map((one) => one.run()))),
};
globalThis.Option = { isNone: (o) => o === null, isSome: (o) => o !== null };
globalThis.Schema = new Proxy(function () {}, { get: () => Schema, apply: () => Schema });
let answers = {}; // step -> what its session returns, over a side with nothing to say; null: the session dies
let steps = [];
let word = null; // the owner's choice about a session that died twice
const named = (name, value) => (assert.ok(!steps.includes(name), `two steps are named ${name}`), steps.push(name), succeed(value));
const side = { summary: "built", files: [], gaps: [] };
globalThis.T3 = {
  title: () => succeed(),
  step: Object.assign((name) => named(name, "a timeout"), { try: (name) => named(name, { outcome: "done", value: 0 }) }),
  ask: (name) => named(name, { value: { choice: word } }),
  agent: { try: (name) => named(name, answers[name] === null ? { outcome: "failed", reason: "a timeout" } : { outcome: "done", value: { ...side, ...answers[name] } }) },
};
const { seamsOf } = await import("./epic-seams.mjs");
const { verdictOf } = await import("./epic-loops.mjs");
const { mergeOrder } = await import("./github.mjs");

const build = (given, choice) => {
  [answers, steps, word] = [given, [], choice];
  const one = (value) => ({ api: value, web: value });
  return seamsOf({
    input: { root: "/root" },
    run: { id: "run" },
    plan: { repos: [{ repo: "api", task: "" }, { repo: "web", task: "" }], seams: [{ provider: "api", consumers: ["web"], need: "orders" }] },
    repos: one({ path: "/r" }),
    places: one({ path: "/w" }),
    inRepo: () => ({}),
    neighbours: () => "",
    rulesFor: () => "",
    prompts: { seam: "", "seam-review": "" },
    log: [],
    end: (reason) => Effect.fail(new Error(reason)),
  }).run();
};
const review = { fixes: [{ repo: "web", fix: "read the total" }], note: "" };
// What a using side lacks goes to the serving side; what it still lacks after the review stays with the seam.
const [seam] = await build({ "seam-1-consumer-web": { gaps: ["a total"] }, "seam-1-review": review, "seam-1-consumer-review-web": { gaps: ["a currency"] } });
assert.deepEqual([seam.gaps, seam.open], [["`web`: a total"], ["`web`: a currency"]]);
// A session that dies is started again, under a name no other session of the seam has.
await build({ "seam-1-provider": null, "seam-1-consumer-web": { gaps: ["a total"] }, "seam-1-review": { fixes: [] } });
assert.ok(steps.includes("seam-1-provider-again") && steps.includes("seam-1-provider-gaps"));
// One that dies twice waits for the owner, who may end the epic there.
await assert.rejects(build({ "seam-1-consumer-web": null, "seam-1-consumer-web-again": null }, "stop"), /the owner ended the run/);
assert.ok(!steps.includes("seam-1-review"));

// The root goes first only while it has no task; with one, a seam it uses holds it back like any other.
const seams = [{ provider: "api", consumers: ["web", "root"] }];
assert.deepEqual(mergeOrder(["web", "api"], [{ provider: "api", consumers: ["web"] }]), ["root", "api", "web"]);
assert.deepEqual(mergeOrder(["root", "web", "api"], seams), ["api", "root", "web"]);

const asked = { from: "web", to: "api", id: "total", answer: null };
assert.deepEqual(verdictOf([], [{ ...asked, answer: { status: "refused" } }]), ["passed", "the loops passed"]);
assert.deepEqual(verdictOf([], [asked]), ["failed", "requests are left without an answer: web to api (total)"]);
assert.deepEqual(verdictOf(["api"], [asked]), ["failed", "the loops of api did not pass; requests are left without an answer: web to api (total)"]);
console.log("ok");
