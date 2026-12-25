// What a command relies on when it acts. The issue has to be the program's by proof. The project has to trust the writers of
// the command and of the request at that moment. The key has to sign the reply.
import assert from "node:assert/strict";
import { after, afterEach, test } from "node:test";
import { at, did, edit, home, loseStore, made, on, removeFiles, replies, root, run, save, scene, stage, startedWith, URL } from "../support/commands.mjs";
import { loseKey } from "../support/records.mjs";
import { commands, fakeStep, records, refused } from "../support/runtime.mjs";

after(removeFiles);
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
      assert.doesNotMatch(replies()[0], new RegExp(`${id}|r2|e1`));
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
        assert.deepEqual([acts(), replies()], [[], []], `${body} at ${paused}`);
        assert.deepEqual(stops().map((key) => [key, records.get(key)]), kept, `${body} at ${paused}`);
        commands.gh = gh;
      }
});

test("a command that no longer stands ends and leaves the issue to the next one", async () => {
  for (const change of [() => { stage.trusted = ["someone"]; }, () => edit({ body: "/t3 program" }), () => edit({ deleted: true })]) {
    scene(at(made("Sell things.", false)));
    await assert.rejects(on("/t3 epic", { step: pausedAt("start", change) }), /stopped: /);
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
  stage.issue.comments.nodes.push(await save("epic", "e1", { task: "A shop\n\nSell things.", fromIssue: true }), made(mark("epic", "e1", "started", "e1")));
  await on("/t3 resume");
  assert.deepEqual(did(), ["seen", "reply"]);
  assert.match(replies()[0], /holds text of friend.*`\/t3 resume \{"task": "…"\}`/);
});

test("a new run starts only while the project trusts everyone who wrote its request, and with the text that was read", async () => {
  for (const body of ["/t3 program", "/t3 epic"])
    for (const [change, reason] of [
      [() => { stage.trusted = ["owner"]; }, /holds text of friend, who is not on the list of trusted users.*Nothing started/],
      [() => { stage.issue.body = "Sell other things."; }, /was edited after the command was read\. Nothing started/],
    ]) {
      scene(at({ ...made("Sell things.", false), author: { login: "friend" } }));
      stage.trusted = ["owner", "friend"];
      await on(body, { step: pausedAt("start", change) });
      assert.deepEqual(did(), ["seen", "reply"]);
      assert.match(replies()[0], reason);
      // The issue is free for the next command.
      stage.trusted = ["owner", "friend"];
      await on(body, { after: "completed" });
      assert.deepEqual(did(), ["seen", "start", "reply"]);
    }
});

test("a resume takes the task of a person the project trusts no more only from T3, and with a new one from its own writer", async () => {
  const goal = "A shop\n\nSell things.";
  const ended = async (input) => {
    scene(at({ ...made("Sell things.", false), author: { login: "friend" } }));
    stage.issue.comments.nodes.push(await save("program", id, input, "aa"));
    stage.issue.comments.nodes.push(made(mark("program", id, "started", "aa")));
  };
  await ended({ goal, fromIssue: true });
  await on("/t3 resume");
  assert.deepEqual(did(), ["seen", "reply"]);
  assert.match(replies()[0], /holds text of friend, who is not on the list.*Nothing started\. To go on with a task of your own, write `\/t3 resume \{"goal": "…"\}`/);
  // The advice works at once, since the refused command holds nothing.
  await on('/t3 resume {"goal":"PRD.md"}', { after: "completed" });
  assert.deepEqual(startedWith(), { project: root, issue: URL, program: id, goal: "PRD.md" });
  stage.trusted = ["owner", "friend"];
  await on("/t3 resume");
  assert.deepEqual(startedWith(), { project: root, issue: URL, program: id, goal, fromIssue: true });
  stage.trusted = ["owner"];
  await on('/t3 resume {"goal":"PRD.md"}');
  assert.deepEqual(startedWith(), { project: root, issue: URL, program: id, goal: "PRD.md" });
  // Whoever started the program from T3 gave it the same words themselves.
  await ended({ goal });
  await on("/t3 resume");
  assert.deepEqual(startedWith(), { project: root, issue: URL, program: id, goal });
  await assert.rejects(on('/t3 resume {"fromIssue":false}').then(() => { throw new Error(replies()[0]); }), /Cannot restore the settings/);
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
    assert.deepEqual([...records.keys()].filter((key) => !/^(?:run-settings\/|records\/part$)/.test(key)), []);
  }
  process.env.PATH = PATH;
  await on("/t3 program");
  assert.match(replies()[0], /^<!-- proof \S+ -->\n▶️ The program/);
});
