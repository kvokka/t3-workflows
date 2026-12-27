// What a command relies on when it acts. The issue has to be the program's by proof. The project has to trust the writers of
// the command and of the request at that moment. The key has to sign the reply.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, afterEach, test } from "node:test";
import { at, command, did, edit, home, link, loseStore, made, on, removeFiles, replies, root, run, save, scene, stage, startedWith, URL } from "../support/commands.mjs";
import { loseKey, plain as textOf } from "../support/records.mjs";
import { commands, fakeStep, git, records, refused } from "../support/runtime.mjs";

after(removeFiles);
const { worktreeOf } = await import("../../workflows/src/runs/worktrees.mjs");
const { settingsFrom } = await import("../../workflows/src/settings/file.mjs");
const { gh } = commands;
afterEach(() => { commands.gh = gh; });
const id = "a1b2c3d4";
const tags = [`program-${id}`];
const sealed = { identity: true };
const mark = (...parts) => `<!-- t3 ${parts.join(" ")} -->`;
const live = () => [run("program", "r2", { tags }), run("epic", "e1", { key: `${id}/m4`, parent: "r2", status: "paused" })];
// What acts on a run or tells of one started: nothing of it may happen.
const acts = () => stage.calls.filter(([what]) => ["cancel", "wake", "start"].includes(what));
const stops = () => [...records.keys()].filter((key) => key.startsWith("program-stops/"));

test("a marker copied into another issue stops, wakes and names no program, whatever account wrote it", async () => {
  // The program reports to an issue of another repository.
  for (const [body, runs] of [[mark("program", id), live()], [mark("program", id, "m4"), live()], [mark("epic", "e1", "api"), live()]])
    for (const command of ["/t3 stop!", "/t3 stop", "/t3 resume"]) {
      scene(at({ ...made(`Sell things.\n\n${body}`), madeAs: "" }), runs);
      await on(command);
      assert.deepEqual([acts(), stops()], [[], []], `${command} at ${body}`);
      assert.match(replies()[0], /Nothing runs on this issue|Nothing this T3 can vouch for was started/);
      assert.doesNotMatch(textOf(replies()[0]), new RegExp(`${id}|r2|e1`));
    }
});

test("an issue that a run made stays its program's whatever people make of the text, in a new T3 as long as the marker and its signature stay", async () => {
  const milestone = `Milestone 4\n\n${mark("program", id, "m4")}`;
  const cut = [["cancel", "r2"], ["cancel", "e1"]];
  for (const body of ["Rewritten by the owner", `Milestone 4\n\n${mark("program", "99999999", "m1")}`]) {
    scene(at({ ...made(body), madeAs: mark("program", id, "m4") }), live());
    await on("/t3 stop!");
    assert.deepEqual(acts(), cut);
  }
  for (const [change, expected] of [
    [(body) => body.replace("Milestone 4", "Milestone 4, in blue"), cut],
    [(body) => body.replace(id, "99999999"), []],
    [(body) => body.replace(/^<!-- proof .*\n/, ""), []],
  ]) {
    scene(at(made(milestone)), live(), sealed);
    await loseStore();
    stage.issue.body = change(stage.issue.body);
    await on("/t3 stop!");
    assert.deepEqual(acts(), expected, stage.issue.body);
  }
});

test("a command reaches the program that reports to its issue or to one above it, and none of the same id that reports elsewhere or has no issue yet", async () => {
  // Another server made the issue and signed it. On this one somebody started a program under the same id.
  const other = "https://github.com/o/api/issues/12";
  const program = "https://github.com/o/shop/issues/9";
  const own = mark("program", id), milestone = mark("program", id, "m4");
  const cases = [
    [own, null, { url: URL }, true], [own, null, { url: other }, false], [own, null, null, false],
    [own, { url: other }, { url: other }, true], // somebody put the whole program under another one's issue
    [milestone, { url: program }, { url: program }, true], [milestone, { url: program }, { url: other }, false],
    [milestone, { url: program, parent: { url: other } }, { url: other }, true], [milestone, null, { url: program }, false],
    [milestone, { url: program }, null, false], [milestone, { url: program }, {}, false],
  ];
  for (const [body, parent, home, reached] of cases) {
    const signed = async () => {
      scene(at({ ...made(`Sell things.\n\n${body}`), parent }), live(), { ...sealed, homes: { [id]: home } });
      await loseStore();
    };
    const what = JSON.stringify([body, parent, home]);
    const kept = { hard: true, url: "https://stop.example.org" };
    for (const [command, done] of [["/t3 stop!", [["cancel", "r2"], ["cancel", "e1"]]], ["/t3 stop", []], ["/t3 resume", [["wake", "e1"]]]]) {
      await signed();
      await on(command, { seed: reached ? {} : { "program-stops/r2": kept } });
      assert.deepEqual(acts(), reached ? done : [], `${command} at ${what}`);
      if (reached) assert.deepEqual(stops(), ["program-stops/r2"], what);
      else assert.deepEqual([stops(), records.get("program-stops/r2")], [["program-stops/r2"], kept], what);
      if (!reached) assert.match(replies()[0], command !== "/t3 resume" ? /Nothing runs on this issue/ : home?.url ? /^(?:<!-- proof \S+ -->\n)?The program `a1b2c3d4` of this T3 reports to an issue that is neither this one nor a parent of it\. Nothing started/ : /has no settings of the program|belongs to the program/);
      assert.doesNotMatch(replies().join(), /o\/api|issues\/9/);
    }
  }
  // On a new server nothing is kept of a program yet. A run that a person started for this issue counts, and one for another
  // issue doesn't, also once the program is known.
  for (const [home, address] of [[null, URL.replace("shop", "Shop")], [{ url: URL }, `${URL}#issue-2345678`], [{ url: URL }, URL.replace("https://", "http://www.")]]) {
    const seed = { "run-settings/r2": given(address), "run-settings/r3": given(other) };
    const runs = [run("program", "r3", { tags, status: "paused" }), ...live()];
    for (const [command, done] of [["/t3 stop!", [["cancel", "r2"], ["cancel", "e1"]]], ["/t3 resume", [["wake", "e1"]]]]) {
      scene(issueOf(), runs, { ...sealed, homes: { [id]: home } });
      await loseStore();
      await on(command, { seed });
      assert.deepEqual([acts(), stops()], [done, ["program-stops/r2"]], `${command} with ${JSON.stringify(home)}`);
    }
  }
  // This T3 opened the program's own issue and could not record it yet.
  scene(at(made(`Sell things.\n\n${own}`)), live(), { homes: { [id]: {} } });
  await on("/t3 resume");
  assert.deepEqual(acts(), [["wake", "e1"]]);
  // The run that a command started here is known by its whole id before it has found its issue, with the runs after it.
  for (const home of [null, { url: other }]) {
    scene(issueOf(made(mark("program", id, "started", "r9"))), [...live(), run("program", "r9", { status: "paused" }),
      run("program", "next", { key: `${id}/m5/r9`, by: "r9", status: "paused" }), run("program", "far", { key: `${id}/m5/r2`, by: "r2", status: "paused" })], { homes: { [id]: home } });
    await on("/t3 stop!");
    assert.deepEqual([acts(), stops()], [[["cancel", "r9"], ["cancel", "next"]], ["program-stops/r9"]]);
  }
});

// What the store keeps of a run that was started with this issue.
const given = (issue) => ({ settings: settingsFrom("", "settings.toml"), since: 0, issue });

test("a command on an issue that somebody detached reaches neither the program nor the epic that made it, whatever this T3 knows of the issue", async () => {
  const program = "https://github.com/o/shop/issues/9", other = "https://github.com/o/shop/issues/8";
  const under = (...above) => above.reduceRight((parent, url) => ({ url, parent }), null);
  const m4 = `${URL.slice(0, -1)}7`;
  const cases = [
    // The issue of the milestone, and the one that its epic made for a member.
    [mark("program", id, "m4"), [[program]], [[]], live(), {}, ["r2", "e1"]],
    [mark("epic", "e1", "api"), [[m4, program]], [[], [m4, other]], live(), {}, ["r2", "e1"]],
    // The same where the run got the issue as its input, and for an epic that nobody but a person started.
    [mark("program", id, "m4"), [[program]], [[other]], live(), { "run-settings/r2": given(program) }, ["r2", "e1"]],
    [mark("epic", "e1", "api"), [[program]], [[]], [run("epic", "e1", { status: "paused" })], { "run-settings/e1": given(program) }, ["e1"]],
  ];
  for (const [body, attached, detached, runs, seed, reached] of cases)
    for (const above of [...attached, ...detached])
      for (const command of ["/t3 stop!", "/t3 stop", "/t3 resume"]) {
        const what = `${command} at ${body} under ${above}`;
        scene(at({ ...made(`Sell things.\n\n${body}`), parent: under(...above) }), runs, { homes: { [id]: { url: program } } });
        await on(command, { seed });
        const ofProgram = reached.includes("r2");
        if (attached.includes(above)) {
          assert.deepEqual(acts(), command === "/t3 stop!" ? reached.map((run) => ["cancel", run]) : command === "/t3 resume" ? [["wake", "e1"]] : [], what);
          assert.deepEqual(stops(), ofProgram ? ["program-stops/r2"] : [], what);
        } else assert.deepEqual([acts(), stops(), /^(?:Nothing runs on this issue|The program .* reports to an issue that is neither|This issue belongs to the epic)/.test(replies()[0])], [[], [], true], what);
      }
});

test("a command that waits while somebody detaches its issue touches neither the program nor the epic any more, and says so", async () => {
  const program = "https://github.com/o/shop/issues/9";
  for (const [body, runs, seed, steps] of [
    [mark("program", id, "m4"), live, {}, { "/t3 stop!": ["stop", "cancel"], "/t3 stop": ["stop"], "/t3 resume": ["no-stop", "wake-e1"] }],
    [mark("epic", "e1", "api"), () => [run("epic", "e1", { status: "paused" })], { "run-settings/e1": given(program) }, { "/t3 stop!": ["cancel"], "/t3 resume": ["wake-e1"] }],
  ])
    for (const [command, names] of Object.entries(steps))
      for (const [i, paused] of names.entries()) {
        scene(at({ ...made(`Sell things.\n\n${body}`), parent: { url: program } }), runs(), { homes: { [id]: { url: program } } });
        await assert.rejects(on(command, { seed, step: pausedAt(paused, () => { stage.issue.parent = null; }) }), /stopped: Somebody detached this issue from the/);
        const what = `${command} at ${paused}`;
        // What had taken effect before stays, and the reply tells it.
        assert.deepEqual([acts(), stops()], [[], i ? ["program-stops/r2"] : []], what);
        assert.match(replies()[0], i ? /has no effect there\. Nothing started\. The program `a1b2c3d4` (?:starts no other milestone|goes on after its milestone)/ : /has no effect there\. Nothing started\.$/m, what);
      }
});

test("a hard stop that waited cuts nothing off after a newer command decided about the run, and one that stands already goes through", async () => {
  const slot = `github-commands/${encodeURIComponent(URL)}`;
  const woken = { command: 8, url: null, hard: false };
  const epic = () => at(made("Sell things.", false), [made(mark("epic", "e1", "started", "e1"))]);
  for (const [paused, issue, runs, newer, cut] of [
    // The newer command came to the same issue, or to another one of the program.
    ["stop", issueOf, live, { [slot]: 8, "program-stops/r2": woken }, []], ["stop", issueOf, live, { "program-stops/r2": woken }, []], ["stop", issueOf, live, { [slot]: 8 }, []],
    ["cancel", issueOf, live, { [slot]: 8 }, [["cancel", "r2"], ["cancel", "e1"]]],
    ["cancel", epic, () => [run("epic", "e1")], { [slot]: 8 }, []], ["cancel", epic, () => [run("epic", "e1")], {}, [["cancel", "e1"]]],
  ]) {
    scene(issue(), runs());
    const going = on("/t3 stop!", { step: pausedAt(paused, () => { for (const [key, value] of Object.entries(newer)) records.set(key, value); }) });
    if (cut.length) await going;
    else await assert.rejects(going, /skipped: superseded by another command/);
    assert.deepEqual([acts(), records.get("program-stops/r2")?.hard], [cut, paused === "cancel" && issue === issueOf ? true : newer["program-stops/r2"]?.hard], `${paused} ${JSON.stringify(newer)}`);
  }
});

test("the key of an epic directs no command to a program: only an epic that a run of the program started stands for it", async () => {
  // A comment of the workflow on the issue says that the epic `e1` started there. A program of the same server is at work too.
  const own = () => at(made("Sell things.", false), [made(mark("epic", "e1", "started", "e1"))]);
  const of = (key, more) => [run("program", "r2", { tags, status: "paused" }), run("epic", "e1", { key, status: "paused", ...more })];
  for (const key of ["manual", `${id}/m4`, `${id}/m4-extra`, `${id}/m4/r2`]) {
    scene(own(), of(key));
    await on("/t3 stop!");
    assert.deepEqual([acts(), stops()], [[["cancel", "e1"]], []], key);
    await on("/t3 stop");
    assert.match(replies()[0], /^The epic `e1` starts nothing after it/);
    assert.deepEqual([acts(), stops()], [[], []], key);
    await on("/t3 resume");
    assert.deepEqual([acts(), stops()], [[["wake", "e1"]], []], key);
  }
  // The same epic as the build of milestone 4, by the command on the issue it made for its member `api`.
  const member = () => at({ ...made(`Sell things.\n\n${mark("epic", "e1", "api")}`), parent: { url: "https://github.com/o/shop/issues/9" } });
  scene(member(), of(`${id}/m4`, { parent: "r2" }));
  await on("/t3 stop!");
  assert.deepEqual([acts(), stops()], [[["cancel", "r2"], ["cancel", "e1"]], ["program-stops/r2"]]);
  scene(member(), of(`${id}/m4`, { parent: "r2" }));
  await on("/t3 resume");
  assert.deepEqual(acts(), [["wake", "r2"], ["wake", "e1"]]);
  // Its program is known also once the epic has ended and nobody waits for it.
  scene(member(), of(`${id}/m4`, { by: "r2", endedAt: "then", status: "completed" }));
  await on("/t3 stop");
  assert.deepEqual([acts(), stops()], [[], ["program-stops/r2"]]);
  assert.match(replies()[0], /^The program `a1b2c3d4` ends once its milestone/);
  // Without that word the member's issue is of an epic alone.
  scene(member(), of(`${id}/m4`));
  await on("/t3 stop!", { seed: { "run-settings/e1": given("https://github.com/o/shop/issues/9") } });
  assert.deepEqual([acts(), stops()], [[["cancel", "e1"]], []]);
});

test("a program that somebody gave the key of a next milestone is no run of the program: a stop and a resume leave it alone", async () => {
  const chain = [run("program", "r2", { tags, status: "paused" }), run("program", "own", { key: `${id}/m5/r2`, status: "paused" }),
    run("program", "next", { key: `${id}/m6/r2`, by: "r2", status: "paused" })];
  scene(issueOf(), chain);
  await on("/t3 stop!");
  assert.deepEqual([acts(), stops()], [[["cancel", "r2"], ["cancel", "next"]], ["program-stops/r2"]]);
  scene(issueOf(), chain);
  await on("/t3 resume");
  assert.deepEqual(acts(), [["wake", "r2"], ["wake", "next"]]);
});

test("on a new server a program whose id only begins like that of the issue's is left alone", async () => {
  scene(at(made(`Goal.\n\n${mark("program", id)}`)), [run("program", `${id}ffff`, { tags: ["program-99999999"], status: "paused" }), run("program", `${id}eeee`, { status: "paused", key: "own" })],
    { ...sealed, homes: { [id]: { url: URL } } });
  await loseStore();
  await on("/t3 stop!");
  assert.deepEqual([acts(), stops()], [[["cancel", `${id}eeee`]], [`program-stops/${id}eeee`]]);
});

test("a command takes no run for its own that somebody gave the key of its comment, whether its own start arrived or not", async () => {
  const { start } = T3;
  try {
    for (const lost of [false, true]) {
      scene(at(made("Sell things.", false)));
      if (lost) T3.start = () => Effect.fail(new Error("request lost"));
      if (lost) await assert.rejects(on("/t3 epic"), /request lost/);
      else {
        await on("/t3 epic");
        assert.deepEqual(did(), ["seen", "start", "reply"]);
      }
      stage.runs.push(run("epic", "e9", { key: "github/N7", stranger: true, status: "paused" }));
      for (const command of ["/t3 stop!", "/t3 resume"]) {
        await on(command, { after: "cancelled" });
        assert.deepEqual(acts(), [], command);
      }
    }
  } finally {
    T3.start = start;
  }
});

// The command goes on after a pause at the step `paused`, before which `change` has happened.
const pausedAt = (paused, change) => {
  const play = fakeStep((_name, _options, effect) => effect);
  const before = (name) => Effect.sync(() => { if (name === paused) change(); });
  return Object.assign((name, options, effect) => play(name, options, Effect.andThen(before(name), effect)), { try: play.try });
};
const issueOf = (...comments) => at(made(`Goal.\n\n${mark("program", id)}`), comments);

test("a command acts only while the project still trusts who wrote it, and not while the list cannot be read", async () => {
  const unread = () => { commands.gh = (args, options) => args.join(" ").includes("trusted-users.toml") ? refused("HTTP 502") : gh(args, options); };
  for (const [change, reason] of [[() => { stage.trusted = ["someone"]; }, /stopped: owner is no longer on the list of trusted users/], [unread, /HTTP 502/]])
    for (const [body, runs, steps] of [
      ["/t3 program", [], ["reserve", "start"]],
      ["/t3 epic", [], ["reserve", "start"]],
      ["/t3 stop", live(), ["reserve", "stop"]],
      ["/t3 stop!", live(), ["reserve", "stop", "cancel"]],
      ["/t3 resume", live(), ["reserve", "no-stop", "wake-e1"]],
    ])
      for (const paused of steps) {
        scene(runs.length ? issueOf() : at(made("Sell things.", false)), runs);
        let kept;
        await assert.rejects(on(body, { step: pausedAt(paused, () => { change(); kept = stops().map((key) => [key, records.get(key)]); }) }), reason, `${body} at ${paused}`);
        // What took effect before is told, once the list says no.
        const [said] = replies();
        const told = change === unread ? undefined : { cancel: /^The program `a1b2c3d4` starts no other milestone\. Write `\/t3 stop!` again to cut off what still runs\./, "wake-e1": /^The program `a1b2c3d4` goes on after its milestone\. The command no longer stands/ }[paused];
        assert.deepEqual([acts(), replies().length], [[], told ? 1 : 0], `${body} at ${paused}`);
        if (told) assert.match(said, told);
        assert.deepEqual(stops().map((key) => [key, records.get(key)]), kept, `${body} at ${paused}`);
        commands.gh = gh;
      }
});

test("a command writes nothing on GitHub for a person who lost the trust, but for the report of what it did before", async () => {
  const lose = () => { stage.trusted = ["someone"]; };
  const unread = () => { commands.gh = (args, options) => args.join(" ").includes("trusted-users.toml") ? refused("HTTP 502") : gh(args, options); };
  const ended = () => [run("epic", "e1", { endedAt: "then", status: "completed" })];
  const epic = () => at(made("Sell things.", false), [made(mark("epic", "e1", "started", "e1")), made(mark("epic", "e1", "end", "passed"))]);
  const plain = () => at(made("Sell things.", false));
  for (const [body, issue, runs, effect] of [
    ["/t3 help", plain, []], ["/t3 stop", plain, []], ["/t3 stop!", plain, []], ["/t3 resume", plain, []],
    ["/t3 stop", epic, [run("epic", "e1")]], ["/t3 epic", epic, [run("epic", "e1")]], ["/t3 program", issueOf, live()],
    ["/t3 resume", epic, ended()], ["/t3 resume", epic, [run("epic", "e1")]], ['/t3 resume {"reviews":2}', issueOf, live()],
    ["/t3 epic", plain, [], "start"], ["/t3 stop", issueOf, live(), "stop"], ["/t3 resume", issueOf, live(), "wake"],
    ["/t3 resume", issueOf, [run("program", "r2", { tags })], "no-stop"],
  ]) {
    scene(issue(), runs);
    await on(body);
    const [said] = replies();
    assert.deepEqual([did()[0], replies().length], ["seen", 1], body);
    for (const change of body === "/t3 help" ? [lose, unread] : [lose])
      for (const paused of ["seen", "reply"]) {
        scene(issue(), runs);
        const answered = on(body, { step: pausedAt(paused, change) });
        const reports = effect && paused === "reply";
        if (reports) await answered;
        else await assert.rejects(answered, change === lose ? /stopped: owner is no longer on the list of trusted users/ : /HTTP 502/, `${body} at ${paused}`);
        commands.gh = gh;
        assert.deepEqual([did().includes("seen"), replies().map(textOf)], [paused !== "seen", reports ? [textOf(said)] : []], `${body} at ${paused}`);
      }
  }
});

test("a command that no longer stands ends and leaves the issue to the next one", async () => {
  for (const change of [() => { stage.trusted = ["someone"]; }, () => edit({ body: "/t3 program" }), () => edit({ deleted: true })]) {
    scene(at(made("Sell things.", false)));
    await assert.rejects(on("/t3 epic", { step: pausedAt("start", change) }), /stopped: /);
    await command.onEnd({}, { id: "run", outcome: "stopped" }).run();
    assert.deepEqual([...records.keys()].filter((key) => key.startsWith("github-starts/")), []);
    stage.trusted = ["owner"];
    await on("/t3 epic", { after: "stopped" });
    assert.deepEqual(did(), ["seen", "start", "reply"]);
  }
  await assert.rejects(on("/t3 epic", { truth: { deleted: true } }), /skipped: the comment was deleted/);
  assert.deepEqual(stage.calls, []);
});

test("an epic whose task a stranger wrote by now ends nothing of the epic before it", async () => {
  const retired = run("epic", "e1", { key: "k", version: 1, retired: true });
  scene(at({ ...made("Sell things.", false), author: { login: "friend" } }), [retired]);
  stage.issue.comments.nodes.push(await save("epic", "e1", { task: "A shop\n\nSell things.", writers: ["friend"] }), made(mark("epic", "e1", "started", "e1")));
  await on("/t3 resume");
  assert.deepEqual(did(), ["seen", "reply"]);
  assert.match(replies()[0], /holds text of friend.*`\/t3 resume \{"task": "…"\}`/);
});

test("a new epic in place of an old one acts only while the project trusts who wrote the task, at each step", async () => {
  // T3 has no version of the epic, whose loop `l1` still runs. The epic has uncommitted work in its worktree.
  const retired = async (more = {}) => {
    for (const tree of git(root, "worktree", "list", "--porcelain").match(/^worktree .+$/gm).slice(1)) git(root, "worktree", "remove", "--force", "--force", tree.slice(9));
    for (const branch of git(root, "branch", "--format=%(refname:short)", "--list", "epic/*").split("\n").filter(Boolean)) git(root, "branch", "-qD", branch);
    git(root, "stash", "clear");
    scene(at({ ...made("Sell things.", false), author: { login: "friend" } }),
      [run("epic", "e1", { version: 1, retired: true }), run("review-loop", "l1", { key: "e1/build/platform", parent: "e1" })]);
    stage.trusted = ["owner", "friend"];
    stage.issue.comments.nodes.push(await save("epic", "e1", { task: "A shop\n\nSell things.", writers: ["friend"], ...more }), made(mark("epic", "e1", "started", "e1")));
    const { path } = await worktreeOf(root, "epic/e1", git(root, "rev-parse", "HEAD"), undefined, { id: "e1" }).run();
    writeFileSync(join(path, "open"), "not committed");
    return () => [git(path, "status", "--porcelain"), git(root, "stash", "list")];
  };
  const lose = () => { stage.trusted = ["owner"]; };
  const cut = [["cancel", "e1"], ["cancel", "l1"]];
  for (const [paused, done, said] of [["cancel", [], /^`?https/], ["ended", cut, /The epic `e1` was cancelled before that/], ["begun", cut, /The epic `e1` was cancelled before that/],
    ["start", cut, /The epic `e1` was cancelled before that/]]) {
    const work = await retired();
    await assert.rejects(on("/t3 resume", { step: pausedAt(paused, lose) }), /stopped: .* holds text of friend, who is not on the list of trusted users/);
    assert.deepEqual(acts(), done, paused);
    assert.match(replies()[0], /holds text of friend.*Nothing started\..*write `\/t3 resume \{"task": "…"\}`/, paused);
    assert.match(replies()[0], said, paused);
    if (paused !== "start") assert.deepEqual(work(), ["?? open", ""], paused);
  }
  // A base that is gone, or one without a map, is found before anything ends.
  for (const base of ["gone", "HEAD~"]) {
    await retired();
    await on(`/t3 resume {"base":${JSON.stringify(base)}}`);
    assert.deepEqual([did(), acts()], [["seen", "reply"], []], base);
    assert.match(replies()[0], /^No epic can start from the base `(?:gone|HEAD~)`\. Nothing started\./);
  }
  // A loop that the old epic started after the command had read its runs is left alone as well.
  await retired();
  const late = () => {
    lose();
    stage.runs.push(run("review-loop", "l2", { key: "e1/build/api", parent: "e1" }));
    link(stage.runs.at(-1));
  };
  await assert.rejects(on("/t3 resume", { step: pausedAt("ended", late) }), /holds text of friend/);
  assert.deepEqual(acts(), cut);
  // The new epic has started by then, so its reply stands. The issues of the old one stay open.
  for (const trusted of [["owner"], ["friend"]]) {
    await retired();
    await assert.rejects(on("/t3 resume", { step: pausedAt("close", () => { stage.trusted = trusted; }) }), /stopped: /);
    assert.deepEqual([acts().at(-1)[0], did().includes("close")], ["start", false]);
    assert.match(replies()[0], /The epic `abcdef0123456789` started/);
    assert.match(replies()[1], /The new epic goes on\. The issues of the epic `e1` that are still open stay so: close them yourself\./);
  }
  // A person who loses the trust while their own command waits ends it as well, and a task in the command needs nobody else's.
  for (const paused of ["ended", "begun", "start"]) {
    const work = await retired();
    await assert.rejects(on("/t3 resume", { step: pausedAt(paused, () => { stage.trusted = ["friend"]; }) }), /stopped: owner is no longer on the list/);
    assert.deepEqual(acts(), cut, paused);
    const [open, stash] = work();
    assert.deepEqual([open, /left on epic\/e1$/.test(stash)], paused === "start" ? ["", true] : ["?? open", false], paused);
    assert.match(replies().join(), new RegExp("^The epic `e1` was cancelled before that, and its branches keep its work\\. " +
      `${paused === "start" ? "What nobody had committed in its worktrees is in the stashes `left on <branch>` there\\. " : ""}The command no longer stands, and nothing else of it happened\\.`));
  }
  for (const paused of ["cancel", "ended", "begun", "start"]) {
    await retired();
    await on('/t3 resume {"task":"Sell tea."}', { step: pausedAt(paused, lose) });
    assert.deepEqual([startedWith().task, startedWith().writers], ["Sell tea.", ["owner"]], paused);
    assert.match(git(root, "stash", "list"), /left on epic\/e1/);
  }
});

test("a new run starts only while the project trusts everyone who wrote its request, and with the text that was read", async () => {
  for (const body of ["/t3 program", "/t3 epic"])
    for (const [change, reason] of [
      [() => { stage.trusted = ["owner"]; }, /holds text of friend, who is not on the list of trusted users.*Nothing started/],
      [() => { stage.issue.body = "Sell other things."; }, /was edited after the command was read, so write the command again\. Nothing started\./],
    ]) {
      scene(at({ ...made("Sell things.", false), author: { login: "friend" } }));
      stage.trusted = ["owner", "friend"];
      await assert.rejects(on(body, { step: pausedAt("start", change) }), /^Error: stopped: /);
      assert.deepEqual(did(), ["seen", "reply"]);
      assert.match(replies()[0], reason);
      // The issue is free for the next command.
      stage.trusted = ["owner", "friend"];
      await on(body, { after: "stopped" });
      assert.deepEqual(did(), ["seen", "start", "reply"]);
    }
});

test("a resume takes the task of a person the project trusts no more only from T3, and with a new one from its own writer", async (t) => {
  const goal = "A shop\n\nSell things.";
  const ended = async (input) => {
    scene(at({ ...made("Sell things.", false), author: { login: "friend" } }));
    stage.issue.comments.nodes.push(await save("program", id, input, "aa"));
    stage.issue.comments.nodes.push(made(mark("program", id, "started", "aa")));
  };
  const kept = () => records.get(`inputs/program/${id}/aa ${URL}`);
  for (const earlier of [true, false]) {
    await ended({ goal, writers: ["friend"] });
    // An earlier version kept no names. Those of the issue count in their place.
    if (earlier) Object.assign(kept(), { writers: undefined, fromIssue: true });
    await on("/t3 resume");
    assert.deepEqual(did(), ["seen", "reply"]);
    assert.match(replies()[0], /holds text of friend, who is not on the list.*Nothing started\. To go on with a task of your own, write `\/t3 resume \{"goal": "…"\}`/);
  }
  // The advice works at once, since the refused command holds nothing. A file has its history in the repository.
  writeFileSync(join(root, "PRD.md"), "# Shop\n");
  git(root, "add", "PRD.md");
  git(root, "commit", "-qm", "docs: add the goal");
  t.after(() => git(root, "reset", "-q", "--hard", "HEAD~"));
  await on('/t3 resume {"goal":"PRD.md"}', { after: "completed" });
  assert.deepEqual(startedWith(), { project: root, issue: URL, program: id, goal: "PRD.md" });
  stage.trusted = ["owner", "friend"];
  await on("/t3 resume");
  assert.deepEqual(startedWith(), { project: root, issue: URL, program: id, goal, writers: ["friend"] });
  stage.trusted = ["owner"];
  await on('/t3 resume {"goal":"PRD.md"}');
  assert.deepEqual(startedWith(), { project: root, issue: URL, program: id, goal: "PRD.md" });
  // Whoever started the program from T3 gave it the same words themselves.
  await ended({ goal });
  await on("/t3 resume");
  assert.deepEqual(startedWith(), { project: root, issue: URL, program: id, goal });
  // A new text in the command is that of its writer, for this run and for those that go on with it. The issue may change.
  stage.trusted = ["owner", "friend"];
  await on('/t3 resume {"goal":"Sell tea."}', { truth: { author: { login: "friend" } } });
  assert.deepEqual(startedWith(), { project: root, issue: URL, program: id, goal: "Sell tea.", writers: ["friend"] });
  await ended({ goal, writers: ["owner"] });
  stage.trusted = ["owner"];
  await on("/t3 resume");
  assert.deepEqual(startedWith(), { project: root, issue: URL, program: id, goal, writers: ["owner"] });
  await assert.rejects(on('/t3 resume {"writers":[]}').then(() => { throw new Error(replies()[0]); }), /Cannot restore the settings/);
});

test("a key that cannot sign ends the command before it touches GitHub or takes the issue", async (t) => {
  scene(at(made("Sell things.", false)), [], sealed);
  const { PATH } = process.env;
  loseKey(t, home);
  // What a person wants stopped stops without the key as well.
  // A record of another T3, which this one could check by the key alone, does not get in the way.
  scene(issueOf({ ...made(`<!-- proof AAAA -->\nBuilt.\n\n${mark("program", id, "m1", "report")}`), forged: true }), live(), sealed);
  await on("/t3 stop!");
  assert.deepEqual(stage.calls, [["seen"], ["cancel", "r2"], ["cancel", "e1"]]);
  await assert.rejects(on("/t3 stop"), /stopped: The program `a1b2c3d4` ends once its milestone is merged or dropped.* The issue got no answer: ssh-keygen /);
  assert.deepEqual([did(), stops()], [["seen"], ["program-stops/r2"]]);
  scene(at(made("Sell things.", false)), [], sealed);
  for (const body of ["/t3 program", "/t3 epic", "/t3 help"]) {
    await assert.rejects(on(body), /stopped: Nothing done for .*#issuecomment-7\. ssh-keygen .* cannot read .*id_ed25519, the key of commands\.identity.*No such file/);
    assert.deepEqual(stage.calls, []);
    assert.deepEqual([...records.keys()].filter((key) => !/^(?:run-settings\/|records\/https%3A%2F%2Fpart$)/.test(key)), []);
  }
  process.env.PATH = PATH;
  await on("/t3 program");
  assert.match(replies()[0], /^<!-- proof \S+ -->\n▶️ The program/);
});
