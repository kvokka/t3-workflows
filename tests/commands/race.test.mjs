// Commands on one issue that overlap: a run that pauses frees its slot, so the next comment is handled before it goes on.
// Each webhook has a journal of its own, and all share one T3 store.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { after, test } from "node:test";
import { plainKey } from "../../workflows/src/engine/keys.mjs";
import { versions } from "../../workflows/src/engine/versions.mjs";
import { settingsPath } from "../../workflows/src/settings/file.mjs";
import { numbered, unedited, writtenOn } from "../support/github.mjs";
import { startedBy, vouch, vouchIssue } from "../support/records.mjs";
import { sandbox } from "../support/repos.mjs";
import { commands, fakeStart, fakeStep, records, refused, replay } from "../support/runtime.mjs";

const { repo, cleanup } = sandbox("commands");
after(cleanup);
const root = repo("shop");
mkdirSync(dirname(settingsPath()), { recursive: true });
writeFileSync(settingsPath(), `[commands.repositories]\n"o/shop" = ${JSON.stringify(root)}\n`);
const url = "https://github.com/o/shop/issues/1";
const slot = `github-starts/${encodeURIComponent(url)}`;
const latest = `github-commands/${encodeURIComponent(url)}`;
let body, issue, runs, starts, fail, owner;
const places = {}; // the issue each comment was written on
const addresses = new Map(); // of the replies, by their text
const shown = () => numbered(issue.url, issue.comments.nodes.map((c) => ({ ...c, ...(addresses.has(c.body) && { url: addresses.get(c.body) }) })));
const replies = [], cancelled = [], wakes = [], shows = [];
commands.on = (file, args) => {
  if (["gh", "git", "tail", "flock", "timeout", "bun"].includes(file)) return;
  assert.equal(file, "t3");
  const id = args[2];
  if (args[1] === "resume") {
    wakes.push(id);
    return fail === "resume-" + id ? refused("reply lost") : {};
  }
  assert.equal(args[1], "show");
  shows.push(id);
  const run = id === "command1" ? owner : runs.find((r) => r.id === id);
  assert.ok(run);
  if (fail === "raced") records.set(slot, { owner: "other", key: "github/N9" });
  return { run: { pauses: 1, updatedAt: "2025-01-01T00:59:59Z", ...run, runId: id }, steps: run.steps ?? [] };
};
commands.gh = (args) => {
  const line = args.join(" ");
  const [, id] = /(?:comments\/|id0?=N)(\d+)/.exec(line) ?? [];
  if (args[1].startsWith("repos/")) return { id: Number(id), node_id: "N" + id };
  if (line.includes("addReaction")) return { data: { r0: { subject: { id: "N" + id, body }, reaction: { content: "EYES" } } } };
  if (line.includes("trusted-users.toml")) return { data: { repository: { object: { text: 'github = ["owner"]', isTruncated: false } } } };
  if (line.includes("node(id:")) return { data: { node: writtenOn(places[id], id, body) } };
  if (args[1] === "graphql") return fail === "read" && line.includes("comments(first:") ? refused("offline")
    : { data: { resource: { ...issue, comments: { ...issue.comments, nodes: shown() } } } };
  assert.equal(args[1], "comment");
  if (fail === "reply") return refused("reply lost");
  replies.push(args.at(-1));
  addresses.set(args.at(-1), `${url}#issuecomment-${1000 + replies.length}`);
  return addresses.get(args.at(-1));
};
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
const { default: command } = await import("../../workflows/github-comment.mjs");
const { markerLine } = await import("../../workflows/src/github/markers.mjs");
const { default: program } = await import("../../workflows/program.mjs");
const webhook = (id, text) => {
  const history = replay();
  const step = T3.step;
  const request = {
    headers: { "x-github-event": "issue_comment" },
    body: JSON.stringify({ action: "created", repository: { full_name: "o/shop" }, comment: { id, body: text, user: { login: "owner" } } }),
  };
  return (between) => {
    body = text;
    places[id] ??= issue.url;
    for (const c of shown()) if (c.viewerDidAuthor && !c.lastEditedAt) vouch(issue.url, c.body, c.url);
    if (issue.viewerDidAuthor) vouchIssue(issue.url, markerLine(issue.body));
    T3.step = fakeStep((name, options, effect) => step(name, options,
      fail === name && name !== "reply" ? Effect.fail(new Error("offline")) :
      name === "stop" && between ? Effect.andThen(Effect.sync(between), effect) : effect));
    return history.run(command.body(request, { id: "command" + id }));
  };
};
const reset = () => {
  records.clear();
  records.set("program/abcd1234/issue", { url });
  for (const id of Object.keys(places)) delete places[id];
  fail = null;
  issue = { url, title: "Buy", body: "", viewerDidAuthor: false, ...unedited, comments: { nodes: [], pageInfo: { hasNextPage: false } } };
  runs = [];
  starts = cancelled.length = replies.length = wakes.length = shows.length = 0;
  owner = { endedAt: null, status: "paused" };
};
// A run of the program of the first run `first` that the one before it started for the milestone `n`.
const successor = (first, n, run) => {
  runs.push({ workflow: "program", key: `${first.program}/m${n}/${first.id}`, endedAt: null, ...run });
  startedBy(first.id, runs.at(-1));
};
const tags = ["program-abcd1234"];
const later = "2025-01-01T01:00:10Z";
const failed = (name, attempts) => [{ name, attempts, status: "failed" }];

test("neither the receipt nor a reservation need exist when a later webhook runs", async () => {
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
});

test("a stop has no reservation to pin its target: one that first sees the issue after the next command's reply leaves that command's run alone", async () => {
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
});

test("a delayed stop judges a chain by its first run, also after a handoff: no direct restart and no command on another issue moves its cursor", async () => {
  reset();
  const delayStop = webhook(2, "/t3 stop!");
  fail = "read";
  await assert.rejects(delayStop(), /offline/);
  fail = null;
  runs = [
    { workflow: "program", id: "bb", tags, key: "explicit", startedAt: later, endedAt: null },
    { workflow: "program", id: "aa", tags, key: "first", endedAt: "then" },
  ];
  successor({ program: "abcd1234", id: "aa" }, 2, { id: "m2", tags, startedAt: later });
  for (const run of ["aa", "bb"])
    issue.comments.nodes.push({ viewerDidAuthor: true, body: `<!-- t3 program abcd1234 started ${run} -->` });
  await delayStop();
  assert.deepEqual(cancelled, ["m2"]);
  assert.equal(records.get("program-stops/aa").hard, true);
  assert.equal(records.has("program-stops/bb"), false);
});

test("a stop on a milestone's issue cuts a restarted program only when the restart's marker stands before the stop", async () => {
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
});

test("a stop posted while the start's reply was in flight cuts the run only if the run began before it, the slot being free after the marker and onEnd", async () => {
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
      if (when === "after") runs[0].startedAt = later;
      if (name === "handoff") {
        runs[0].endedAt = "then";
        successor({ program: "beef0000", id: "beef0000" }, 2, { id: "m2", startedAt: later });
      }
      await webhook(2, stop)();
      const due = when === "before";
      assert.deepEqual(cancelled, due && name !== "program" ? [name === "epic" ? "beef0000" : "m2"] : []);
      assert.equal(records.has("program-stops/beef0000"), due && name !== "epic");
      assert.equal(replies.at(-1)?.includes("Nothing runs") ?? false, !due);
    }
  }
});

test("a tag lookup for an existing program honours a rejected restart marker", async () => {
  for (const kind of ["matching", "wrong key", "own key", "edited", "stranger"]) {
    reset();
    issue.viewerDidAuthor = true;
    issue.body = "<!-- t3 program abcd1234 -->";
    issue.comments.nodes = [
      { id: "N1", body: "/t3 resume", author: { login: kind === "stranger" ? "other" : "owner" }, lastEditedAt: kind === "edited" ? "now" : null },
      { id: "N2", body: "/t3 stop!" },
      { id: "N3", viewerDidAuthor: true, body: "<!-- t3 program abcd1234 started beef -->" },
    ];
    runs.push({ workflow: "program", id: "beef", tags, key: kind === "wrong key" ? "github/N10" : "github/N1", endedAt: null });
    // A person can give a run of theirs the key of a command.
    if (kind !== "own key") startedBy("command1", runs[0]);
    await webhook(2, "/t3 stop!")();
    assert.deepEqual(cancelled, kind === "matching" ? ["beef"] : []);
  }
});

test("a rejected duplicate does not invalidate the existing reservation", async () => {
  reset();
  const reserved = webhook(1, "/t3 epic");
  fail = "read";
  await assert.rejects(reserved(), /offline/);
  fail = null;
  await webhook(2, "/t3 epic")();
  assert.match(replies.at(-1), /command1/);
  await reserved();
  assert.deepEqual(runs.map((r) => r.key), ["github/N1"]);
});

test("a command that pauses after selecting its chain yields to the next one, a milestone and its parent sharing the chain under separate reservations", async () => {
  for (const milestone of [false, true]) {
    for (const step of ["stop", "no-stop", "wake-aa"]) {
      reset();
      if (milestone) {
        Object.assign(issue, { url: "https://github.com/o/shop/issues/2", parent: { url } });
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
});

test("a resume between the durable hard stop and the cancellation cannot wake the run", async () => {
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
});

test("a resume whose reply was lost wakes the run once more only while its pause is the same, and reports a changed one", async () => {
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
});

test("a start that failed before, after or in its reply keeps the issue: a duplicate is told, a stop ends it, and the next command takes its slot", async () => {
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
    const held = records.get(slot);
    assert.deepEqual({ ...held, key: plainKey(held.key) }, { owner: "command4", key: "github/N4", workflow: "epic" });
    await command.onEnd({}, { id: "command4", outcome: "completed" }).run();
    assert.deepEqual([...records].filter(([key]) => !/^(?:records|run-settings|started-by|program)\//.test(key)), [[latest, 4]]);
  }
});

test("a pause on GitHub before or after dispatch does not redirect an earlier stop to the next explicit start", async () => {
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
});

test("a run whose start reply was lost is the issue's: a resume wakes it and no second one starts, whatever became of its command", async () => {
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
});

test("the exact key names a chain even when the first milestone already ended", async () => {
  reset();
  fail = "after";
  await assert.rejects(webhook(1, "/t3 program")(), /after start/);
  fail = null;
  runs[0].endedAt = "then";
  successor({ program: "beef0000", id: "beef0000" }, 2, { id: "m2", status: "paused" });
  successor({ program: "beef0000", id: "other" }, 2, { id: "restarted", status: "paused" });
  // A person gave a program of their own the key of a successor.
  runs.push({ workflow: "program", key: "beef0000/m3/beef0000", id: "stranger", endedAt: null, status: "paused" });
  await webhook(2, "/t3 resume")();
  await webhook(3, "/t3 stop!")();
  assert.deepEqual(wakes, ["m2"]);
  assert.deepEqual(cancelled, ["m2"]);
  assert.equal(records.get("program-stops/beef0000").hard, true);
});

test("a start still running when T3 frees its cancelled command's slot keeps the issue, and its run is cut once it is known", async (t) => {
  for (const lost of [false, true]) {
    reset();
    const waiting = Promise.withResolvers(), accepted = Promise.withResolvers();
    const start = T3.start;
    t.mock.method(T3, "start", (...args) => Effect.promise(async () => {
      waiting.resolve();
      await accepted.promise;
      const answer = await start(...args).run();
      if (lost) throw Error("reply lost");
      return answer;
    }));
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
});

test("a cancelled owner without onEnd can no longer dispatch, and only its own claim can be reclaimed", async () => {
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
});

test("a late terminal comment cannot redirect a command from the next attempt", async () => {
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
});

test("a start cut off before dispatch loses its reservation to the next command and starts no second run", async () => {
  reset();
  fail = "before";
  const interrupted = webhook(1, "/t3 epic");
  await assert.rejects(interrupted(), /before start/);
  await command.onEnd({}, { id: "command1", outcome: "cancelled" }).run();
  fail = null;
  await webhook(2, "/t3 epic")();
  await assert.rejects(interrupted(), /Lost the start reservation/);
  assert.equal(runs.length, 1);
});

test("a stop reaches the successors dispatched while it ran, and one dispatched after its sweep stops before planning", async () => {
  for (const hard of [false, true]) {
    reset();
    issue.comments.nodes.push({ viewerDidAuthor: true, body: "<!-- t3 program abcd1234 started aa11 -->" });
    runs.push({ workflow: "program", key: "github/N1", id: "aa11", endedAt: null });
    await webhook(2, hard ? "/t3 stop!" : "/t3 stop")(() => {
      successor({ program: "abcd1234", id: "aa11" }, 2, { id: "next" });
      successor({ program: "abcd1234", id: "ff22" }, 2, { id: "restart" });
    });
    assert.deepEqual(cancelled, hard ? ["aa11", "next"] : []);
    assert.equal(records.get("program-stops/aa11").hard, hard);
    // Even a successor dispatched after the cancellation sweep stops before planning.
    const input = { project: root, goal: "Buy", program: "abcd1234", chain: { first: "aa11", milestone: 2, report: "" } };
    const history = replay();
    await assert.rejects(history.run(program.body(input, { id: "next" })), /stopped the program before milestone 2/);
    assert.deepEqual([...history.journal.keys()], ["settings", "settings-kept", "handoff"]);
    T3.step = fakeStep((name, _, effect) => name === "host" ? Effect.succeed({ outcome: "done", value: "ready" })
      : name === "headline" ? Effect.fail(Error("reached planning")) : effect);
    await assert.rejects(program.body({ ...input, chain: { ...input.chain, first: "ff22" } }, { id: "restart" }).run(), /reached planning/);
  }
});
