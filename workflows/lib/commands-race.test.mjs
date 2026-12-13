// Separate webhook journals share one T3 store. A pause frees the concurrency slot.
import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mock } from "node:test";
import { fakeStart, fakeStep, records, replay } from "./test-runtime.mjs";
import { versions } from "./versions.mjs";

const dir = mkdtempSync(join(tmpdir(), "commands-"));
process.on("exit", () => rmSync(dir, { recursive: true, force: true }));
const root = join(dir, "o", "shop");
mkdirSync(root, { recursive: true });
const url = "https://github.com/o/shop/issues/1";
const slot = `github-starts/${encodeURIComponent(url)}`;
const latest = `github-commands/${encodeURIComponent(url)}`;
let body, issue, runs, starts, fail, owner;
const replies = [], cancelled = [], wakes = [], shows = [];
mock.method(childProcess, "execFile", (file, args, _, done) => {
  const send = (data) => done(null, JSON.stringify(data), "");
  if (file === "t3") {
    const id = args[2];
    if (args[1] === "resume") {
      wakes.push(id);
      if (fail === "resume-" + id) return done({ code: 1 }, "", "reply lost");
      return send({});
    }
    assert.equal(args[1], "show");
    shows.push(id);
    const run = id === "command1" ? owner : runs.find((r) => r.id === id);
    assert.ok(run);
    if (fail === "raced") records.set(slot, { owner: "other", key: "github/N9" });
    return send({ run: { pauses: 1, updatedAt: "2025-01-01T00:59:59Z", ...run, runId: id }, steps: run.steps ?? [] });
  }
  assert.equal(file, "gh");
  if (args[1].startsWith("repos/")) {
    const id = args[1].split("/").at(-1);
    return send({ id: Number(id), node_id: "N" + id, html_url: (issue.url ?? url) + "#issuecomment-" + id, body, user: { login: "owner" },
      created_at: "2025-01-01T01:00:00Z", updated_at: "2025-01-01T01:00:00Z" });
  }
  if (args[1] === "graphql") {
    if (args.join(" ").includes("addReaction")) {
      const id = args.find((a) => a.startsWith("id0=")).slice(4);
      return send({ data: { r0: { subject: { id }, reaction: { content: "EYES" } } } });
    }
    if (fail === "read" && args.join(" ").includes("comments(first:")) return done({ code: 1 }, "", "offline");
    return send({ data: { resource: issue } });
  }
  assert.equal(args[1], "comment");
  if (fail === "reply") return done({ code: 1 }, "", "reply lost");
  replies.push(args.at(-1));
  done(null, url, "");
});
syncBuiltinESMExports();
Object.assign(T3, {
  webhook: () => ({}), subject: () => Effect.void,
  skip: (reason) => Effect.succeed(reason),
  stop: (reason) => Effect.fail(new Error(reason)),
  runs: ({ workflow, keyPrefix = "", tag }) => Effect.sync(() =>
    runs.filter((r) => r.workflow === workflow && r.key.startsWith(keyPrefix) && (!tag || r.tags?.includes(tag)))
      .map((r) => ({ startedAt: "2025-01-01T00:59:59Z", ...r }))),
  cancel: (id) => Effect.sync(() => {
    cancelled.push(id);
    Object.assign(runs.find((r) => r.id === id), { endedAt: "now", status: "cancelled" });
  }),
  start: fakeStart(({ name: workflow }, _, { key }) => {
    starts++;
    if (fail === "before") throw Error("before start");
    const id = key === "github/N1" ? "beef0000" : "cafe0000";
    runs.push({ workflow, key, id, endedAt: null });
    if (fail === "after") throw Error("after start");
    return { runId: id };
  }),
});
const { OWNERS, ROOTS } = await import("./connected.mjs");
OWNERS.splice(0, OWNERS.length, "owner");
ROOTS.clear();
ROOTS.set("o/shop", root);
const { default: command } = await import("../github-comment.mjs");
const { default: program } = await import("../program.mjs");
const webhook = (id, text) => {
  const history = replay();
  const step = T3.step;
  const request = {
    headers: { "x-github-event": "issue_comment" },
    body: JSON.stringify({ action: "created", repository: { full_name: "o/shop" }, comment: { id, body: text, user: { login: "owner" } } }),
  };
  return (between) => {
    body = text;
    T3.step = fakeStep((name, options, effect) => step(name, options,
      fail === name && name !== "reply" ? Effect.fail(new Error("offline")) :
      name === "stop" && between ? Effect.andThen(Effect.sync(between), effect) : effect));
    return history.run(command.body(request, { id: "command" + id }));
  };
};
const reset = () => {
  records.clear();
  issue = { title: "Buy", body: "", viewerDidAuthor: false, comments: { nodes: [], pageInfo: { hasNextPage: false } } };
  runs = [];
  starts = cancelled.length = replies.length = wakes.length = shows.length = 0;
  owner = { endedAt: null, status: "paused" };
};

// A review loop is a leaf. Only the program and epic need a scan of children/.
const { runTree } = await import("./commands-resume.mjs");
for (const count of [16, 64]) {
  reset();
  const children = mock.method(T3.store, "entries");
  const add = (parent, workflow, id) => {
    const link = { parent, workflow, id, key: parent + "/" + id };
    records.set(`children/${workflow}/${link.key}`, link);
    runs.push({ ...link, endedAt: null });
  };
  add("p", "epic", "e");
  for (let i = 0; i < count; i++) add("e", "review-loop", "loop-" + i);
  assert.deepEqual(await runTree(["p"]).run(), ["p", ...runs.map((r) => r.id)]);
  assert.equal(children.mock.callCount(), 2);
  children.mock.restore();
}

// Neither the receipt nor a reservation need exist when a later webhook runs.
for (const failure of ["comment", "reserve"]) {
  reset();
  const first = webhook(1, "/t3 epic");
  fail = failure;
  await assert.rejects(first(), /offline/);
  fail = null;
  await webhook(2, "/t3 stop!")();
  await command.onEnd({}, { id: "command2", outcome: "completed" }).run();
  await first();
  assert.equal(starts, 0);
  await webhook(3, "/t3 epic")();
  assert.deepEqual(runs.map((r) => r.key), ["github/N3"]);
}

// The stop has no reservation to pin its target. Even its first observation of
// the issue can be after the next explicit command has delivered its reply.
for (const failure of ["comment", "reserve", "read"]) {
  reset();
  const stop = webhook(2, "/t3 stop!");
  fail = failure;
  await assert.rejects(stop(), /offline/);
  fail = null;
  await webhook(10, "/t3 program")();
  issue.comments.nodes.push({ viewerDidAuthor: true, body: replies.at(-1) });
  await command.onEnd({}, { id: "command10", outcome: "completed" }).run();
  await stop();
  assert.deepEqual(cancelled, []);
  assert.equal(records.has("program-stops/cafe0000"), false);
}

// Direct T3 restarts and commands on another issue don't advance this cursor.
// Judge the chain by its first run, even after an automatic handoff.
reset();
const delayStop = webhook(2, "/t3 stop!");
fail = "read";
await assert.rejects(delayStop(), /offline/);
fail = null;
const tags = ["program-abcd1234"];
const after = "2025-01-01T01:00:10Z";
runs = [
  { workflow: "program", id: "bb", tags, key: "explicit", startedAt: after, endedAt: null },
  { workflow: "program", id: "m2", tags, key: "abcd1234/m2/aa", startedAt: after, endedAt: null },
  { workflow: "program", id: "aa", tags, key: "first", endedAt: "then" },
];
for (const run of ["aa", "bb"])
  issue.comments.nodes.push({ viewerDidAuthor: true, body: `<!-- t3 program abcd1234 started ${run} -->` });
await delayStop();
assert.deepEqual(cancelled, ["m2"]);
assert.equal(records.get("program-stops/aa").hard, true);
assert.equal(records.has("program-stops/bb"), false);

for (const marked of [false, true]) {
  reset();
  issue.body = "<!-- t3 program abcd1234 m1 -->";
  issue.viewerDidAuthor = true;
  const marker = { viewerDidAuthor: true, body: "<!-- t3 program abcd1234 started bb -->" };
  const stop = { id: "N2", body: "/t3 stop!" };
  issue.comments.nodes = marked ? [marker, stop] : [stop, marker];
  runs.push({ workflow: "program", id: "bb", tags, key: "explicit", startedAt: "2025-01-01T01:00:00.980Z", endedAt: null });
  await webhook(2, "/t3 stop!")();
  assert.deepEqual(cancelled, marked ? ["bb"] : []);
}

// The stop was posted while T3 had accepted the run but its reply was still
// in flight. Concurrency frees the slot only after the marker and onEnd.
for (const name of ["epic", "program", "handoff"]) {
  for (const when of ["before", "tie", "after", "wrong key"]) {
    reset();
    const start = name === "epic" ? "/t3 epic" : "/t3 program";
    await webhook(1, start)();
    await command.onEnd({}, { id: "command1", outcome: "completed" }).run();
    assert.equal(records.has(slot), false);
    const stop = name === "program" ? "/t3 stop" : "/t3 stop!";
    issue.comments.nodes = [
      { id: "N1", body: start, author: { login: "owner" } },
      { id: "N2", body: stop },
      { id: "N3", viewerDidAuthor: true, body: replies.pop() },
    ];
    if (when === "wrong key") runs[0].key = "github/N10";
    if (when === "tie") runs[0].startedAt = "2025-01-01T01:00:00.000Z";
    if (when === "after") runs[0].startedAt = after;
    if (name === "handoff") {
      runs[0].endedAt = "then";
      runs.push({ workflow: "program", id: "m2", key: "beef0000/m2/beef0000", startedAt: after, endedAt: null });
    }
    await webhook(2, stop)();
    const due = when === "before";
    assert.deepEqual(cancelled, due && name !== "program" ? [name === "epic" ? "beef0000" : "m2"] : []);
    assert.equal(records.has("program-stops/beef0000"), due && name !== "epic");
    assert.equal(replies.at(-1)?.includes("Nothing runs") ?? false, !due);
  }
}

// A tag lookup for an existing program must honour a rejected restart marker.
for (const test of ["matching", "wrong key", "edited", "stranger"]) {
  reset();
  issue.viewerDidAuthor = true;
  issue.body = "<!-- t3 program abcd1234 -->";
  issue.comments.nodes = [
    { id: "N1", body: "/t3 resume", author: { login: test === "stranger" ? "other" : "owner" }, lastEditedAt: test === "edited" ? "now" : null },
    { id: "N2", body: "/t3 stop!" },
    { id: "N3", viewerDidAuthor: true, body: "<!-- t3 program abcd1234 started beef -->" },
  ];
  runs.push({ workflow: "program", id: "beef", tags, key: test === "wrong key" ? "github/N10" : "github/N1", endedAt: null });
  await webhook(2, "/t3 stop!")();
  assert.deepEqual(cancelled, test === "matching" ? ["beef"] : []);
}

// A rejected duplicate does not invalidate the existing reservation.
reset();
const reserved = webhook(1, "/t3 epic");
fail = "read";
await assert.rejects(reserved(), /offline/);
fail = null;
await webhook(2, "/t3 epic")();
assert.match(replies.at(-1), /command1/);
await reserved();
assert.deepEqual(runs.map((r) => r.key), ["github/N1"]);

// The command can pause after selecting its chain. A milestone and its
// parent have separate command reservations but share that chain.
for (const milestone of [false, true]) {
  for (const step of ["stop", "no-stop", "wake-aa"]) {
    reset();
    if (milestone) {
      issue.url = "https://github.com/o/shop/issues/2";
      issue.viewerDidAuthor = true;
      issue.body = "<!-- t3 program abcd1234 m1 -->";
    } else issue.comments.nodes.push({ viewerDidAuthor: true, body: "<!-- t3 program abcd1234 started aa -->" });
    runs.push({ workflow: "program", key: "start", tags: milestone ? tags : [], id: "aa", status: "paused", endedAt: null });
    const stopped = step === "stop";
    const first = webhook(1, stopped ? "/t3 stop" : "/t3 resume");
    fail = step;
    await assert.rejects(first(), /offline/);
    fail = null;
    if (milestone) {
      issue.url = url;
      issue.body = "<!-- t3 program abcd1234 -->";
    }
    await webhook(2, stopped ? "/t3 resume" : "/t3 stop")();
    await first();
    assert.deepEqual(records.get("program-stops/aa"), { command: 2, hard: false, url: stopped ? null : url + "#issuecomment-2" });
    assert.deepEqual(wakes, stopped ? ["aa"] : []);
  }
}

// A resume between the durable hard stop and cancellation cannot wake the run.
reset();
issue.comments.nodes.push({ viewerDidAuthor: true, body: "<!-- t3 program abcd1234 started aa -->" });
runs.push({ workflow: "program", key: "start", id: "aa", status: "paused", endedAt: null });
const cut = webhook(1, "/t3 stop!");
fail = "cancel";
await assert.rejects(cut(), /offline/);
fail = null;
await webhook(2, "/t3 resume")();
assert.deepEqual(records.get("program-stops/aa"), { hard: true, url: url + "#issuecomment-1" });
assert.deepEqual(wakes, []);
await cut();
assert.deepEqual(cancelled, ["aa"]);

// The second resume can lose its reply before or after T3 accepts it. A
// completed wake has its own journal entry even if that run has failed again.
const failed = (name, attempts) => [{ name, attempts, status: "failed" }];
for (const change of [null, { steps: failed("next", 1) }, { steps: failed("build", 2) },
  { updatedAt: "2025-01-01T01:01:00Z" }, { status: "running" }, { retired: true }]) {
  reset();
  issue.comments.nodes.push({ viewerDidAuthor: true, body: "<!-- t3 epic aa started aa -->" });
  runs.push({ workflow: "epic", key: "start", id: "aa", status: "paused", steps: failed("plan", 1), endedAt: null });
  const child = { workflow: "review-loop", key: "aa/build/api", id: "bb", parent: "aa" };
  records.set(`children/${child.workflow}/${child.key}`, child);
  runs.push({ ...child, status: "paused", steps: failed("build", 1), endedAt: null });
  const resume = webhook(1, "/t3 resume");
  fail = "resume-bb";
  await assert.rejects(resume(), /reply lost/);
  assert.deepEqual(wakes, ["aa", "bb"]);
  fail = null;
  shows.length = 0;
  runs[0].steps = failed("plan", 2);
  Object.assign(runs[1], change);
  await resume();
  assert.deepEqual(shows, ["bb"]);
  assert.deepEqual(wakes, change ? ["aa", "bb"] : ["aa", "bb", "bb"]);
  assert.equal(replies.length, 1);
  assert.equal(replies[0].includes("The pause changed. Check `t3 workflow show bb`"), !!change);
}

for (const failure of ["before", "after", "reply"]) {
  reset();
  const first = webhook(1, "/t3 epic");
  fail = failure;
  await assert.rejects(first(), /before start|after start|reply lost/);
  fail = null;
  runs.unshift({ workflow: "epic", key: "github/N10", id: "unrelated", endedAt: null });
  await webhook(2, "/t3 epic")();
  assert.match(replies[0], /command1/);
  assert.equal(starts, 1);
  await webhook(3, "/t3 stop!")();
  assert.deepEqual(cancelled, failure === "before" ? [] : ["beef0000"]);
  if (failure === "before") assert.match(replies.at(-1), /Stopped the pending command/);
  // A new explicit command can run before the old command's next automatic retry.
  await webhook(4, "/t3 epic")();
  assert.match(replies.at(-1), /epic cafe0000 started cafe0000/);
  const count = replies.length;
  await first();
  assert.equal(starts, 2);
  assert.equal(replies.length, count);
  assert.deepEqual(runs.filter((r) => !r.endedAt).map((r) => r.key), ["github/N10", "github/N4"]);
  await command.onEnd({}, { id: "command1", outcome: "completed" }).run();
  assert.deepEqual(records.get(slot), { owner: "command4", key: "github/N4", workflow: "epic" });
  await command.onEnd({}, { id: "command4", outcome: "completed" }).run();
  assert.deepEqual([...records], [[latest, 4]]);
}

// A pause on GitHub before or after dispatch must not redirect an earlier
// stop to the next explicit start.
for (const failure of ["read", "before"]) {
  reset();
  fail = failure;
  const first = webhook(1, "/t3 epic");
  await assert.rejects(first(), /before start|offline/);
  fail = "read";
  const stop = webhook(2, "/t3 stop!");
  await assert.rejects(stop(), /offline/);
  fail = null;
  await webhook(3, "/t3 epic")();
  issue.comments.nodes.push({ viewerDidAuthor: true, body: replies.at(-1) });
  await stop();
  assert.deepEqual(cancelled, []);
  assert.match(replies.at(-1), /Stopped the pending command/);
  await first();
  assert.deepEqual(runs.map((r) => r.key), ["github/N3"]);
}

for (const state of ["paused", "cancelled", "retired"]) {
  reset();
  fail = "after";
  const first = webhook(1, "/t3 epic");
  await assert.rejects(first(), /after start/);
  fail = null;
  if (state === "cancelled") await command.onEnd({}, { id: "command1", outcome: "cancelled" }).run();
  if (state === "retired") owner = { endedAt: "then", status: "cancelled" }; // no onEnd
  runs[0].status = "paused";
  runs.unshift({ workflow: "epic", key: "github/N10", id: "unrelated", endedAt: null });
  await webhook(2, "/t3 resume")();
  assert.deepEqual(wakes, ["beef0000"]);
  await webhook(3, "/t3 epic")();
  assert.equal(starts, 1);
  if (state === "paused") {
    await first();
    assert.match(replies.at(-1), /epic beef0000 started beef0000/);
    assert.equal(starts, 1);
  }
}

// The exact key names a chain even when the first milestone already ended.
reset();
fail = "after";
await assert.rejects(webhook(1, "/t3 program")(), /after start/);
fail = null;
runs[0].endedAt = "then";
runs.push({ workflow: "program", key: "beef0000/m2/beef0000", id: "m2", endedAt: null, status: "paused" },
  { workflow: "program", key: "beef0000/m2/other", id: "other", endedAt: null, status: "paused" });
await webhook(2, "/t3 resume")();
await webhook(3, "/t3 stop!")();
assert.deepEqual(wakes, ["m2"]);
assert.deepEqual(cancelled, ["m2"]);
assert.equal(records.get("program-stops/beef0000").hard, true);

// T3 may release the cancelled command's slot while its start is still running.
for (const lost of [false, true]) {
  reset();
  const waiting = Promise.withResolvers(), accepted = Promise.withResolvers();
  const start = T3.start;
  T3.start = (...args) => Effect.promise(async () => {
    waiting.resolve();
    await accepted.promise;
    const answer = await start(...args).run();
    if (lost) throw Error("reply lost");
    return answer;
  });
  const first = webhook(1, "/t3 epic")();
  await waiting.promise;
  const firstSteps = T3.step;
  owner = { endedAt: "now", status: "cancelled", steps: [{ name: "start", status: "running" }] };
  await webhook(2, "/t3 stop!")();
  await webhook(3, "/t3 epic")();
  assert.match(replies.at(-1), /Start still in progress/);
  T3.step = firstSteps;
  accepted.resolve();
  if (lost) await assert.rejects(first, /reply lost/);
  else await first;
  T3.start = start;
  await command.onEnd({}, { id: "command1", outcome: "cancelled" }).run();
  assert.deepEqual(cancelled, ["beef0000"]);
  assert.equal(starts, 1);
  assert.ok(!replies.some((text) => text.includes("started beef0000")));
}

// A cancelled owner without onEnd can no longer dispatch. Only its own claim can be reclaimed.
reset();
fail = "before";
await assert.rejects(webhook(1, "/t3 epic")(), /before start/);
owner = { endedAt: "then", status: "cancelled", workflow: "github-comment",
  version: versions["github-comment"] - 1, steps: [{ name: "start", status: "running" }] };
const stale = records.get(slot);
fail = "raced";
await assert.rejects(webhook(2, "/t3 epic")(), /reservation changed/);
assert.equal(records.get(slot).owner, "other");
assert.equal(runs.length, 0);
fail = null;
records.set(slot, stale);
await webhook(3, "/t3 epic")();
assert.deepEqual(runs.map((r) => r.key), ["github/N3"]);

// A late terminal comment cannot redirect a command from the next attempt.
for (const marker of ["started", "input"]) {
  reset();
  for (const mark of ["a1 started a1", "b2 " + marker + " b2", "a1 input a1", "a1 end cancelled",
    "cc started dd", "cc started", "cc started cc extra"])
    issue.comments.nodes.push({ viewerDidAuthor: true, body: "<!-- t3 epic " + mark + " -->" });
  issue.comments.nodes.push({ viewerDidAuthor: true, body: "Quote: <!-- t3 epic cc started cc -->" });
  runs = [{ workflow: "epic", id: "a1", endedAt: "then", key: "old" },
    { workflow: "epic", id: "b2", status: "paused", endedAt: null, key: "new" }];
  await webhook(1, "/t3 resume")();
  assert.deepEqual(wakes, ["b2"]);
  await webhook(2, "/t3 stop!")();
  assert.deepEqual(cancelled, ["b2"]);
  assert.equal(starts, 0);
}

reset();
fail = "before";
const interrupted = webhook(1, "/t3 epic");
await assert.rejects(interrupted(), /before start/);
await command.onEnd({}, { id: "command1", outcome: "cancelled" }).run();
fail = null;
await webhook(2, "/t3 epic")();
await assert.rejects(interrupted(), /Lost the start reservation/);
assert.equal(runs.length, 1);

for (const hard of [false, true]) {
  reset();
  issue.comments.nodes.push({ viewerDidAuthor: true, body: "<!-- t3 program abcd1234 started aa11 -->" });
  runs.push({ workflow: "program", key: "github/N1", id: "aa11", endedAt: null });
  await webhook(2, hard ? "/t3 stop!" : "/t3 stop")(() => {
    runs.push({ workflow: "program", key: "abcd1234/m2/aa11", id: "next", endedAt: null });
    runs.push({ workflow: "program", key: "abcd1234/m2/ff22", id: "restart", endedAt: null });
  });
  assert.deepEqual(cancelled, hard ? ["aa11", "next"] : []);
  assert.equal(records.get("program-stops/aa11").hard, hard);
  // Even a successor dispatched after the cancellation sweep stops before planning.
  const input = { root, goal: "Buy", program: "abcd1234", milestone: 2, chain: "aa11" };
  const history = replay();
  await assert.rejects(history.run(program.body(input, { id: "next" })), /stopped the program before milestone 2/);
  assert.deepEqual([...history.journal.keys()], ["handoff"]);
  T3.step = fakeStep((name, _, effect) => name === "headline" ? Effect.fail(Error("reached planning")) : effect);
  await assert.rejects(program.body({ ...input, chain: "ff22" }, { id: "restart" }).run(), /reached planning/);
}
