// The title and the text of an issue and of a pull request go out once. A step can run again at any time after that, and what
// people have made of them since stays until the run has other words.
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { records, refused } from "../support/runtime.mjs";
import { atEdit, cwd, kinds, lines, shop, started, task, touch, url } from "../support/texts.mjs";

const { subIssue } = await import("../../workflows/src/github/issues.mjs");

beforeEach(() => records.clear());

for (const kind of Object.keys(kinds)) {
  test(`${kind}: what a person writes stays when the step runs again after its end, for the first words and for later ones`, async () => {
    const { hub, put, foot, made } = started(kind);
    for (const words of [{}, { body: "Build another one" }, { title: "Other work", body: "Build another one" }, {}]) {
      const { title = "Work", body = "Build it" } = words;
      const address = await put(words);
      assert.deepEqual([made().title, made().body], [title, `${body}${foot}`]);
      touch(hub, made());
      for (let again = 0; again < 2; again++) assert.equal(await put(words), address);
      assert.deepEqual([made().title, made().body], ["My title", `My edit\n${body}${foot}`]);
    }
  });

  test(`${kind}: a request without an answer goes out again only where GitHub never got it, whatever people did since`, async () => {
    for (const lost of ["request", "reply"])
      for (const touched of [false, true])
        for (const words of [{ body: "Build another one" }, { title: "Other work" }]) {
          const { hub, put, cut, foot, edits, made, sent } = started(kind);
          const { title = "Work", body = "Build it" } = words;
          // GitHub has had these words before, and others since. That says nothing about the request.
          await put(words);
          await put({ title: "Between", body: "Between" });
          const before = sent();
          await cut(edits, lost, words);
          if (touched) touch(hub, made());
          await put(words);
          const kept = touched && lost === "reply";
          assert.deepEqual([made().title, made().body, sent() - before],
            [kept ? "My title" : title, `${kept ? "My edit\n" : ""}${body}${foot}`, lost === "reply" ? 1 : 2], `${lost}, ${touched}, ${title}`);
        }
  });

  test(`${kind}: what a person writes into a new one stays also after a lost reply to its creation`, async () => {
    const { hub, put, cut, foot, creates, made } = started(kind);
    await cut(creates, "reply");
    // They leave the text at first, and the step runs in between.
    hub.rewrite(made().url, undefined, "My own title");
    await put();
    assert.deepEqual([made().title, made().body], ["My own title", `Build it${foot}`]);
    touch(hub, made());
    for (let again = 0; again < 2; again++) assert.equal(await put(), made().url);
    assert.deepEqual([made().title, made().body], ["My title", `My edit\nBuild it${foot}`]);
    await put({ body: "Build another one" });
    assert.deepEqual([made().title, made().body], ["Work", `Build another one${foot}`]);
  });

  test(`${kind}: what a person writes stays wherever the store failed on the way`, async () => {
    const { set, delete: remove } = records;
    try {
      for (let at = 1; ; at++) {
        const { hub, put, foot, made } = started(kind);
        let touched = false, writes = 0;
        hub.on = (args, go) => {
          const answer = go();
          if (args[1] === "create") touch(hub, made()), touched = true;
          return answer;
        };
        const fail = (go) => (...args) => {
          if (touched && ++writes === at) throw new Error("store unavailable");
          return go.apply(records, args);
        };
        Object.assign(records, { set: fail(set), delete: fail(remove) });
        const cut = await put().then(() => false, ({ message }) => assert.equal(message, "store unavailable") ?? true);
        delete records.set;
        delete records.delete;
        for (let again = 0; again < 2; again++) await put();
        assert.deepEqual([made().title, made().body], ["My title", `My edit\nBuild it${foot}`], `write ${at}`);
        if (!cut) return assert.ok(at > 1);
      }
    } finally {
      delete records.set;
      delete records.delete;
    }
  });

  test(`${kind}: where somebody deleted a text from the history, or wrote more than GitHub shows, the words of people stay`, async () => {
    for (const change of [
      (place) => { place.texts.at(-1).deletedAt = "now"; place.texts.at(-1).diff = null; },
      (place, hub) => { for (let n = 0; n < 100; n++) hub.rewrite(place.url, `Mine ${n}`); },
    ]) {
      const { hub, put, cut, edits, made } = started(kind);
      await put();
      await cut(edits, "reply", { body: "Build another one" });
      change(made(), hub);
      hub.rewrite(made().url, "Mine");
      await put({ body: "Build another one" });
      assert.match(made().body, /^Mine/);
    }
  });
}

test("another pull request of the same branch gets the text of the run, also when somebody opened it with their own", async () => {
  const { hub, put, made } = started("pull");
  await put();
  const [first] = hub.pulls;
  first.state = "CLOSED";
  hub.pulls.unshift({ ...first, url: `${hub.url}/pull/90`, state: "OPEN", title: "Mine", body: "My draft", created: "My draft", texts: [], titles: [] });
  assert.equal(await put(), `${hub.url}/pull/90`);
  assert.deepEqual([hub.pulls[0].title, hub.pulls[0].body], ["Work", "Build it"]);
  hub.rewrite(hub.pulls[0].url, "Mine again");
  await put();
  assert.equal(hub.pulls[0].body, "Mine again");
  assert.throws(made);
});

test("what a person writes into a new task stays also when the run knows the task already and still has to edit it", async () => {
  for (const cut of ["parent,id", "addSubIssue(", "issue edit"])
    for (const lost of ["request", "reply"]) {
      records.clear();
      const hub = shop();
      const start = (text = "Build it") => subIssue("run", cwd, url, task, "Work", text).run();
      hub.on = (args, go) => args.join(" ").includes(cut) ? (lost === "reply" && go(), refused("offline")) : go();
      await assert.rejects(start(), /offline/);
      hub.on = null;
      const made = [...hub.issues.values()].at(-1);
      hub.rewrite(made.url, `In blue, please.\n${made.body}`);
      assert.equal(await start(), made.url);
      assert.equal(made.body, `In blue, please.\nBuild it\n\n${task}`, `${lost} at ${cut}`);
      // From then on a new plan brings the text up to date.
      await start("Build another one");
      assert.equal(made.body, `Build another one\n\n${task}`);
    }
});

test("new words go out again after a lost request, though a person has come back to the part that these words share with the old ones", async () => {
  for (const [kind, back, words] of [
    ["task", [undefined, "Work"], { body: "Build another one" }], ["pull", [undefined, "Work"], { body: "Build another one" }],
    ["task", ["Mine", undefined], { title: "Other work" }], ["pull", ["Mine", undefined], { title: "Other work" }],
  ]) {
    const { hub, put, cut, edits, made } = started(kind);
    await put();
    const { body } = made();
    const text = back[0];
    hub.rewrite(made().url, text ?? body, text ? undefined : "My title");
    if (!text) hub.rewrite(made().url, body, "Work");
    else hub.rewrite(made().url, body);
    const seen = [made().title, made().body];
    await cut(edits, "request", words);
    // The person does it all once more.
    hub.rewrite(made().url, text ?? body, text ? undefined : "My title");
    hub.rewrite(made().url, seen[1], seen[0]);
    await put(words);
    assert.deepEqual([made().title, made().body.startsWith(words.body ?? "Build it")], [words.title ?? "Work", true], `${kind}, ${JSON.stringify(words)}`);
  }
});

test("a plan that comes back to its first words has them, also where the creation of the issue is not over", async () => {
  const hub = shop();
  const open = (text) => subIssue("run", cwd, url, task, "Work", text).run();
  hub.on = (args, go) => args[1] === "edit" ? refused("offline") : go();
  await assert.rejects(open("One"), /offline/);
  atEdit(hub, () => {}, true);
  await assert.rejects(open("Two"), /reply lost/);
  for (let again = 0; again < 2; again++) await open("One");
  assert.equal([...hub.issues.values()].at(-1).body, `One${lines}`);
});

test("a new plan for an issue whose creation is not over has its own text, also where only its title is new and the reply got lost", async () => {
  const hub = shop();
  const open = (title) => subIssue("run", cwd, url, task, title, "Build it").run();
  hub.on = (args, go) => args[1] === "edit" ? refused("offline") : go();
  await assert.rejects(open("Work"), /offline/);
  const made = [...hub.issues.values()].at(-1);
  hub.rewrite(made.url, "Mine");
  atEdit(hub, () => {}, true);
  await assert.rejects(open("Other work"), /reply lost/);
  for (let again = 0; again < 2; again++) await open("Other work");
  assert.deepEqual([made.title, made.body], ["Other work", `Build it${lines}`]);
});

test("a pull request that a person closed or gave another target after the reply to its creation got lost gets no second one", async () => {
  for (const change of [{ state: "CLOSED" }, { baseRefName: "release" }]) {
    const { hub, put, cut, creates, made } = started("pull");
    await cut(creates, "reply");
    Object.assign(made(), change);
    await assert.rejects(put(), ({ message }) => message.startsWith(`${made().url} must be open from this repository's epic/abc at`));
    assert.equal(hub.pulls.length, 1);
    Object.assign(made(), { state: "OPEN", baseRefName: "main" });
    assert.equal(await put(), made().url);
    // Later work of the same branch belongs into it as well. It gets a new one only after a merge.
    Object.assign(made(), change);
    await assert.rejects(put({ body: "Build another one" }), /must be open from this repository's epic\/abc at/);
    Object.assign(made(), { state: "MERGED", baseRefName: "main", headRefOid: "earlier" });
    assert.notEqual(await put({ body: "Build another one" }), hub.pulls[0].url);
    assert.equal(hub.pulls.length, 2);
  }
});

test("a T3 that lost its store opens no second pull request beside one that a person closed or gave another target, and a new one after a merge", async () => {
  for (const change of [{ state: "CLOSED" }, { baseRefName: "release" }]) {
    const { hub, put, made } = started("pull");
    await put();
    Object.assign(made(), change);
    records.clear();
    await assert.rejects(put(), /must be open from this repository's epic\/abc at/);
    assert.equal(hub.pulls.length, 1);
    Object.assign(made(), { state: "MERGED", baseRefName: "main", headRefOid: "earlier" });
    await put();
    assert.equal(hub.pulls.length, 2);
  }
});
