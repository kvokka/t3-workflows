// The title and the text of an issue and of a pull request go out once. A step can run again at any time after that, and what
// people have made of them since stays until the run has other words.
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { fakeGitHub } from "../support/github.mjs";
import { keepSettings } from "../support/records.mjs";
import { records, refused } from "../support/runtime.mjs";

const { marker } = await import("../../workflows/src/github/gh.mjs");
const { ownIssue, subIssue } = await import("../../workflows/src/github/issues.mjs");
const { pullRequest, setPulls } = await import("../../workflows/src/github/pulls.mjs");

beforeEach(() => records.clear());
const cwd = "/o/shop";
const url = "https://github.com/o/shop/issues/1";
const task = marker("epic", "abc", "api");
const shop = () => {
  const hub = fakeGitHub("https://github.com/o/shop");
  hub.issue(url, { title: "Goal", body: "Goal body" });
  return hub;
};
// The same for a task and for a pull request: `put(words)` gives it the title and the text, `all()` has the one it made.
const kinds = {
  task: (hub) => ({
    put: ({ title = "Work", body = "Build it" } = {}) => subIssue("run", cwd, url, task, title, body).run(),
    all: () => [...hub.issues.values()].slice(1),
    foot: `\n\n${task}`,
    edits: "issue edit", creates: "issue create",
  }),
  pull: (hub) => ({
    put: ({ title = "Work", body = "Build it" } = {}) => pullRequest(cwd, "epic/abc", null, { title, body: () => body, draft: true }).run(),
    all: () => hub.pulls,
    foot: "",
    edits: "pr edit", creates: "pr create",
  }),
};
const started = (kind) => {
  records.clear();
  const hub = shop();
  const { put, all, foot, edits, creates } = kinds[kind](hub);
  const count = (what) => hub.calls.filter((line) => line.startsWith(what)).length;
  const cut = async (what, lost, words) => {
    hub.on = (args, go) => args.slice(0, 2).join(" ") === what ? (lost === "reply" && go(), refused("offline")) : go();
    await assert.rejects(put(words), /offline/);
    hub.on = null;
  };
  return { hub, put, cut, foot, edits, creates, made: () => { assert.equal(all().length, 1); return all()[0]; }, sent: () => count(edits) };
};
// A person writes above the text, and gives it another title.
const touch = (hub, place) => hub.rewrite(place.url, `My edit\n${place.body}`, "My title");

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

// `act(address)` right before the next edit of a run, which has read the text by then. `lost`: that edit loses its reply.
const atEdit = (hub, act, lost) => {
  hub.on = (args, go) => {
    if (args[1] !== "edit") return go();
    hub.on = null;
    act(args[2]);
    const answer = go();
    return lost ? refused("reply lost") : answer;
  };
};
// A pull request that is ready and closes the issue `url`, `back()` to draft, and `again()` the same final words for it.
const closed = `Closes ${url}.`, held = `Part of ${url}.<!-- closes -->`;
const finished = async () => {
  const { hub, made } = started("pull");
  const again = () => pullRequest(cwd, "epic/abc", made().headRefOid, { title: "Work", body: () => `Build it\n\nCloses ${url}.` }).run();
  await pullRequest(cwd, "epic/abc", null, { title: "Work", body: () => `Build it\n\nCloses ${url}.` }).run();
  const pulls = [{ path: cwd, head: made().headRefOid = "abc", url: made().url }];
  await setPulls("run", "epic/abc", pulls).run();
  return { hub, made, again, back: () => setPulls("run", "epic/abc", pulls, url).run() };
};

test("a pull request that goes back to draft closes no issue and keeps the words of a person, and with the same final words it closes the issue again", async () => {
  const long = `${"漢".repeat(65_000)}\n\nCloses ${url}.`; // more bytes than an argument can have
  for (const lost of [false, true])
    for (const text of [`Merge after Friday.\n\nCloses ${url}.`, `Merge after Friday, part of ${url}.`, long]) {
      const { hub, made, again, back } = await finished();
      atEdit(hub, (at) => hub.rewrite(at, text, "My title"), lost);
      if (lost) await assert.rejects(back(), /reply lost/);
      for (let more = 0; more < 2; more++) await back();
      assert.ok(made().isDraft && made().title === "My title" && made().body === text.replace(closed, held), `${lost}, ${text.slice(0, 30)}`);
      for (let more = 0; more < 2; more++) await again();
      assert.ok(made().body === text && made().title === "My title", `${lost}, ${text.slice(0, 30)}`);
    }
  // An earlier text that a person puts back at that moment is their newest one all the same.
  const { hub, made, back } = await finished();
  hub.rewrite(made().url, "Short text");
  hub.rewrite(made().url, `Longer text\n\nCloses ${url}.`);
  atEdit(hub, (at) => hub.rewrite(at, "Short text"));
  await back();
  assert.equal(made().body, "Short text");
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

// The issue of a task and the one a program opens for itself: `open()` puts it there, or finds it when the step runs again.
const issues = {
  task: () => subIssue("run", cwd, url, task, "Work", "Build it").run(),
  own: () => ownIssue("run", cwd, task, "Work", "Build it").run().then((made) => made.url),
};
const lines = `\n\n${task}`;
const edited = (hub) => hub.calls.filter((line) => line.startsWith("issue edit")).length;
const long = (length) => "a".repeat(length - 4) + "LAST";
const MOST = 65_536; // the characters GitHub takes in a body

for (const [kind, open] of Object.entries(issues)) {
  test(`${kind}: once an issue is opened, the run writes nothing into what a person made of it, whatever they took out and however long it is`, async () => {
    const hub = shop();
    const address = await open();
    const before = edited(hub);
    for (const length of [10, 59_999, 60_000, 60_001, 64_000, MOST]) {
      hub.rewrite(address, long(length), "My title");
      for (let again = 0; again < 2; again++) assert.equal(await open(), address);
      const { title, body } = hub.issues.get(address);
      assert.deepEqual([title, body === long(length), edited(hub)], ["My title", true, before], `${length}`);
    }
  });

  test(`${kind}: the edit that ends a creation leaves the words of a person whole, or alone where they leave no room for the hidden lines`, async () => {
    const room = MOST - lines.length;
    for (const [length, fits] of [[59_999, true], [60_001, true], [room, true], [room + 1, false], [MOST, false]]) {
      records.clear();
      const hub = shop();
      hub.on = (args, go) => args[1] === "edit" ? refused("offline") : go();
      await assert.rejects(open(), /offline/);
      hub.on = null;
      const made = [...hub.issues.values()].at(-1);
      hub.rewrite(made.url, long(length), "My title");
      if (!fits) {
        await assert.rejects(open(), /issues\/2 has no room for what the run has to add, and has your text as you wrote it\. Shorten it, then resume the run/);
        assert.ok(made.body === long(length) && made.title === "My title", `${length}`);
        hub.rewrite(made.url, long(room));
      }
      assert.equal(await open(), made.url);
      assert.ok(made.body === long(Math.min(length, room)) + lines && made.title === "My title", `${length}`);
    }
  });

  test(`${kind}: what a person writes at the moment of that edit stays, also when the server stops right after it`, async () => {
    for (const identity of [null, "/keys/ours"])
      for (const stop of [false, true])
        for (const [words, after] of [["In blue, please."], ["In blue, please.\n\n<!-- begun example -->"], ["In blue, please.", "In red, please."]]) {
          records.clear();
          keepSettings("run", identity);
          const hub = shop();
          let made, over = false;
          hub.on = (args, go) => {
            if (over && stop) return refused("the server stopped");
            if (args[1] !== "edit" || made) return go();
            made = [...hub.issues.values()].at(-1);
            // The run has read the text by now, and its request is on the way.
            hub.rewrite(made.url, words, "My title");
            const answer = go();
            if (after) hub.rewrite(made.url, after);
            over = true;
            return answer;
          };
          if (stop) await assert.rejects(open(), /the server stopped/);
          else await open();
          hub.on = null;
          for (let again = 0; again < 2; again++) assert.equal(await open(), made.url);
          const signature = made.body.match(/^<!-- proof \S+ -->\n/)?.[0] ?? "";
          assert.deepEqual([made.title, made.body, signature !== ""], ["My title", `${signature}${after ?? words}${lines}`, identity !== null], `${identity}, ${stop}, ${after}`);
        }
  });

  test(`${kind}: a person has their words back where the hidden lines do not fit, what they took out stays out, and an answer to each edit ends the attempts`, async () => {
    const begin = () => { records.clear(); return shop(); };
    let hub = begin();
    atEdit(hub, (at) => hub.rewrite(at, "漢".repeat(MOST)));
    for (let again = 0; again < 2; again++) await assert.rejects(open(), /has no room for what the run has to add, and has your text as you wrote it/);
    const last = () => [...hub.issues.values()].at(-1);
    assert.ok(last().body === "漢".repeat(MOST));
    // They shorten it at the moment they get it back.
    hub = begin();
    let edits = 0;
    hub.on = (args, go) => {
      if (args[1] === "edit") hub.rewrite(args[2], ["a".repeat(MOST), "Short"][edits++]);
      return go();
    };
    await open();
    assert.equal(last().body, `Short${lines}`);
    // The run stopped after its edit, whose text is back once the person has thought again.
    hub = begin();
    atEdit(hub, () => {}, true);
    await assert.rejects(open(), /reply lost/);
    const { body } = last();
    hub.rewrite(last().url, `A secret\n${body}`);
    hub.rewrite(last().url, body);
    await open();
    assert.equal(last().body, body);
    // Another program answers each edit with a text of its own.
    hub = begin();
    hub.on = (args, go) => {
      const answer = go();
      if (args[1] === "edit") hub.rewrite(args[2], `Checked after ${edited(hub)} edits.`);
      return answer;
    };
    await open();
    assert.equal(last().body, `Checked after ${edited(hub)} edits.`);
    assert.ok(edited(hub) < 10);
  });
}

test("a run changes back only what it changed, and a person who comes back to an earlier text has it, whatever the run once made of that", async () => {
  // Their own sentences look like those of the run.
  const own = `Only the API. Part of ${url}. The web client follows.\n\n${closed}`;
  let scene = await finished();
  scene.hub.rewrite(scene.made().url, own);
  await scene.back();
  assert.equal(scene.made().body, own.replace(closed, held));
  await scene.again();
  assert.equal(scene.made().body, own);
  // They take out what they had written, and the text is one that a run could have made.
  scene.hub.rewrite(scene.made().url, `${held.replace("<!-- closes -->", "")} The docs are still missing.`);
  scene.hub.rewrite(scene.made().url, `Part of ${url}.`);
  await scene.back();
  assert.equal(scene.made().body, `Part of ${url}.`);
  // They open the way for the issue to stay open after the run had closed it, and the store failed right then.
  scene = await finished();
  await scene.back();
  const { delete: remove } = records;
  records.delete = (key) => { if (key.startsWith("edits/")) throw new Error("store unavailable"); return remove.call(records, key); };
  await assert.rejects(scene.again(), /store unavailable/).finally(() => { delete records.delete; });
  scene.hub.rewrite(scene.made().url, `Build it\n\nPart of ${url}.`);
  await scene.again();
  assert.equal(scene.made().body, `Build it\n\nPart of ${url}.`);
  // The same line twice, once before the edit of the run and once before the step repeats.
  scene = await finished();
  const { body } = scene.made();
  for (const text of [`A note.\n${body}`, body]) scene.hub.rewrite(scene.made().url, text);
  atEdit(scene.hub, () => {}, true);
  await assert.rejects(scene.back(), /reply lost/);
  for (const text of [`Another note.\n${body.replace(closed, held)}`, body.replace(closed, held)]) scene.hub.rewrite(scene.made().url, text);
  await scene.back();
  assert.equal(scene.made().body, body.replace(closed, held));
});

test("a run knows its own edit after a stop by what it was about to send, also where people had or have the same text, and where they share its account", async () => {
  for (const login of ["t3", "owner"]) {
    const begin = async () => {
      const scene = await finished();
      scene.hub.login = login;
      return { ...scene, body: scene.made().body, changed: scene.made().body.replace(closed, held) };
    };
    // The text was there before, and the run wrote over newer words.
    let { hub, made, back, body, changed } = await begin();
    for (const text of [changed, body]) hub.rewrite(made().url, text);
    atEdit(hub, (at) => hub.rewrite(at, "In blue, please."), true);
    await assert.rejects(back(), /reply lost/);
    await back();
    assert.equal(made().body, "In blue, please.", login);
    // A person comes to the same text after the edit.
    ({ hub, made, back, changed } = await begin());
    atEdit(hub, () => {}, true);
    await assert.rejects(back(), /reply lost/);
    for (const text of ["In blue, please.", changed]) hub.rewrite(made().url, text);
    await back();
    assert.equal(made().body, changed, login);
  }
  // The edit never arrived. Only the account tells that somebody else wrote its text.
  const { hub, made, back } = await finished();
  const text = made().body.replace(closed, held);
  hub.on = (args, go) => args[1] === "edit" ? refused("offline") : go();
  await assert.rejects(back(), /offline/);
  hub.on = null;
  for (const one of ["In blue, please.", text]) hub.rewrite(made().url, one);
  await back();
  assert.equal(made().body, text);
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

test("a person who writes at the moment of one edit after the other has their last words there", async () => {
  // Texts that the change of the run leaves as they are, all but the signature, or not at all.
  const each = (hub, texts) => {
    hub.on = (args, go) => {
      if (args[1] === "edit" && texts.length) hub.rewrite(args[2], texts.shift());
      return go();
    };
  };
  for (const texts of [["First", "Second"], [`First\n\nCloses ${url}.`, "Second"], ["First", ""]]) {
    const { hub, made, back } = await finished();
    each(hub, [...texts]);
    await back();
    assert.equal(made().body, texts[1]);
  }
  for (const open of Object.values(issues))
    for (const texts of [["First", "Second"], [`First${lines}`, `Second${lines}`], ["First", `Second${lines}`]]) {
      records.clear();
      keepSettings("run", "/keys/ours");
      const hub = shop();
      each(hub, [...texts]);
      const { body } = hub.issues.get(await open());
      assert.equal(body.replace(/^<!-- proof \S+ -->\n/, ""), `Second${lines}`);
    }
  // And so has one who comes back to a text that lacks the signature alone.
  records.clear();
  keepSettings("run", "/keys/ours");
  const hub = shop();
  hub.on = (args, go) => args[1] === "edit" ? refused("offline") : go();
  await assert.rejects(issues.task(), /offline/);
  hub.on = null;
  const made = [...hub.issues.values()].at(-1);
  for (const text of [`First${lines}`, "Second", `First${lines}`]) hub.rewrite(made.url, text);
  await issues.task();
  assert.equal(made.body.replace(/^<!-- proof \S+ -->\n/, ""), `First${lines}`);
});

test("what a run without a key wrote over right before it stopped comes back also for a run that signs", async () => {
  for (const [first, then] of [[null, "/keys/ours"], ["/keys/ours", null]]) {
    records.clear();
    keepSettings("first", first);
    keepSettings("then", then);
    const hub = shop();
    const open = (run) => subIssue(run, cwd, url, task, "Work", "Build it").run();
    atEdit(hub, (at) => hub.rewrite(at, "In blue, please."), true);
    await assert.rejects(open("first"), /reply lost/);
    const made = hub.issues.get(await open("then"));
    assert.equal(made.body.replace(/^<!-- proof \S+ -->\n/, ""), `In blue, please.${lines}`);
  }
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
