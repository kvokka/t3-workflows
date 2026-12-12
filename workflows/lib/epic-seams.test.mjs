// The seams of an epic (lib/epic-seams.mjs) built by sessions that answer at once, the order its pull requests merge in
// and the end its loops and its board give it, without T3: `node lib/epic-seams.test.mjs`.
import assert from "node:assert/strict";
import "./test-runtime.mjs";

let answers = {}; // step -> what its session returns, over a side with nothing to say; null: the session dies
let steps = [];
let models;
let word = null; // the owner's choice about a session that died twice
const named = (name, value) => (assert.ok(!steps.includes(name), `two steps are named ${name}`), steps.push(name), Effect.succeed(value));
const side = { summary: "built", files: [], gaps: [] };
Object.assign(T3, {
  step: Object.assign((name) => named(name, { dead: true, details: "failed" }), { try: (name) => named(name, { outcome: "done", value: 0 }) }),
  ask: (name) => named(name, { value: { choice: word } }),
  agent: { try: (name, { model }) => {
    models[name] = model;
    return named(name, answers[name] === null ? { outcome: "failed", reason: "the agent's turn was cut short: failed", thread: { threadId: "lost" } } : { outcome: "done", value: { ...side, ...answers[name] } });
  } },
});
const { seamsOf } = await import("./epic-seams.mjs");
const { verdictOf } = await import("./epic-loops.mjs");
const { mergeOrder } = await import("./github.mjs");

const build = (given, choice, input = {}, coder) => {
  models = {};
  [answers, steps, word] = [given, [], choice];
  const one = (value) => ({ api: value, web: value });
  return seamsOf({
    input: { root: "/root", ...input },
    run: { id: "run" },
    plan: { repos: [{ repo: "api", task: "" }, { repo: "web", task: "" }], seams: [{ provider: "api", consumers: ["web"], need: "orders" }] },
    repos: { api: { path: "/api" }, web: { path: "/web", coder } },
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
const { CODER, ARCHITECT } = await import("./sessions.mjs");
assert.deepEqual(models["seam-1-review"], CODER);
assert.deepEqual(models["seam-1-provider"], ARCHITECT);

const custom = (model) => ({ instanceId: "local", model });
const input = { seam: custom("side"), seamReviewer: custom("review") };
await build({ "seam-1-review": review }, null, input, custom("web"));
assert.deepEqual(models["seam-1-review"], input.seamReviewer);
assert.deepEqual(models["seam-1-provider"], input.seam);
assert.deepEqual(models["seam-1-consumer-web"], custom("web"));
assert.deepEqual(models["seam-1-consumer-review-web"], custom("web"));
await build({}, null, { seamReviewer: null });
assert.ok(!steps.includes("seam-1-review"));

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
assert.deepEqual(verdictOf([], [{ ...asked, answer: { status: "refused" }, seen: true }]), ["passed", "the loops passed"]);
assert.deepEqual(verdictOf([], [{ ...asked, answer: { status: "refused" }, seen: false }]), ["failed", "answers are left unseen: web from api (total)"]);
assert.deepEqual(verdictOf([], [asked]), ["failed", "requests are left without an answer: web to api (total)"]);
assert.deepEqual(verdictOf(["api"], [asked]), ["failed", "the loops of api did not pass; requests are left without an answer: web to api (total)"]);
console.log("ok");
