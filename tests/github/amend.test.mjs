// A run changes a part of a text where people write at the same time: the edit that ends the creation of an issue, and the line
// of a pull request that closes one. Whatever comes between, people have their last words there.
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { keepSettings } from "../support/records.mjs";
import { records, refused } from "../support/runtime.mjs";
import { atEdit, closed, cwd, edited, finished, held, issues, lines, long, MOST, shop, task, url } from "../support/texts.mjs";

const { subIssue } = await import("../../workflows/src/github/issues.mjs");
const { pullRequest } = await import("../../workflows/src/github/pulls.mjs");

beforeEach(() => records.clear());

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

// Each way a run changes a part of a text: `act()` does it, `last()` has what it changes, and `want(words)` is what becomes
// of the words of a person there.
const ways = {
  task: () => ({ hub: shop(), act: issues.task, want: (words) => words + lines }),
  own: () => ({ hub: shop(), act: issues.own, want: (words) => words + lines }),
  pull: async () => {
    const { hub, back, made } = await finished();
    return { hub, act: back, last: made, want: (words) => words.replace(closed, held) };
  },
};
const scene = async (way) => {
  records.clear();
  const made = await ways[way]();
  const before = made.hub.calls.length;
  return { last: () => [...made.hub.issues.values()].at(-1), ...made, edits: () => made.hub.calls.slice(before).filter((line) => / edit /.test(line)).length };
};

test("an edit of a run is its own also once the server has another account, whose words are those of a person", async () => {
  for (const way of Object.keys(ways))
    for (const lost of ["request", "reply"])
      for (const before of ["t3", "owner"]) // the second one shares its account with a person
        for (const words of ["Personal words", `Personal words\n\n${closed}`]) {
          const { hub, act, last, want } = await scene(way);
          hub.signIn(before);
          hub.on = (args, go) => {
            if (args[1] !== "edit") return go();
            hub.rewrite(args[2], words, "Personal");
            if (lost === "reply") go();
            return refused("offline");
          };
          await assert.rejects(act(), /offline/);
          hub.on = null;
          hub.signIn("new");
          for (let again = 0; again < 2; again++) await act();
          assert.deepEqual([last().title, last().body], ["Personal", want(words)], `${way}, ${lost}, ${before}`);
        }
  // The account changes right before an edit goes out, and the reply gets lost or arrives. It can come back too.
  for (const way of Object.keys(ways))
    for (const lost of [true, false])
      for (const then of ["new", "t3"]) {
        const { hub, act, last, want } = await scene(way);
        hub.on = (args, go) => {
          if (args[1] !== "edit") return go();
          hub.on = null;
          hub.rewrite(args[2], "Personal words", "Personal");
          hub.signIn("new");
          const answer = go();
          return lost ? refused("offline") : answer;
        };
        if (lost) await assert.rejects(act(), /offline/);
        else await act();
        hub.signIn(then);
        for (let again = 0; again < 2; again++) await act();
        assert.deepEqual([last().title, last().body], ["Personal", want("Personal words")], `${way}, ${lost}, ${then}`);
      }
  // The edit never arrived, and a person wrote its very text with the account that the server gets later.
  const { hub, act, last, want } = await scene("pull");
  const text = want(last().body);
  hub.on = (args, go) => args[1] === "edit" ? refused("offline") : go();
  await assert.rejects(act(), /offline/);
  hub.on = null;
  for (const one of ["In blue, please.", text]) hub.rewrite(last().url, one);
  hub.signIn("owner");
  await act();
  assert.equal(last().body, text);
});

test("whoever writes beside each edit of a run ends its attempts, and once they stop their last words are there, with the change of the run where it can", async () => {
  const EDITS = 6;
  for (const way of Object.keys(ways))
    for (const order of ["before", "after"])
      for (const more of ["", `\n\n${closed}`])
        for (const times of [1, 2, 3, 4, 5, EDITS, Infinity]) {
          const { hub, act, last, want, edits } = await scene(way);
          const what = `${way}, ${order}, ${times}${more}`;
          let n = 0;
          const write = (url) => { if (n < times) hub.rewrite(url, `Personal words ${++n}${more}`); };
          hub.on = (args, go) => {
            if (args[1] !== "edit") return go();
            if (order === "before") write(args[2]);
            const answer = go();
            if (order === "after") write(args[2]);
            return answer;
          };
          const cut = order === "before" && times >= EDITS;
          for (let attempt = 1; attempt <= (times === Infinity ? 2 : 1); attempt++) {
            const said = await act().then(() => null, ({ message }) => message);
            assert.ok(edits() <= attempt * EDITS, `${what}: ${edits()} edits`);
            if (cut) assert.match(said, /^Somebody wrote into \S+ right before each of 6 edits of the run, so their last text can be missing there\. .* Stop what writes there, then resume the run/, what);
            // A pull request alone needs the change of the run, so without it the step fails and runs again.
            else if (said) assert.match(said, /^\S+pull\/2 closes \S+issues\/1 with its merge again, since somebody wrote that line back/, what);
          }
          hub.on = null;
          for (let again = 0; again < 2; again++) await act();
          // The change comes with the first three edits of an attempt. The later ones only give people their words back.
          const words = `Personal words ${n}${more}`, changed = times < 3 || cut || (way === "pull" && more);
          assert.ok(last().body === want(words) || (!changed && last().body === words), `${what}: ${last().body}`);
          assert.deepEqual([...records.keys()].filter((key) => key.startsWith("edits/")), [], what);
        }
});

test("a pull request gets back the line that closes its issue, or the step says that it could not, and lines of a person about other issues stay", async () => {
  const theirs = `Example: Part of #45.<!-- closes -->\nPart of ${url.replace("/1", "/999")}.<!-- closes -->\n`;
  const { hub, made, back, again } = await finished();
  await back();
  hub.rewrite(made().url, theirs + made().body);
  await again();
  assert.equal(made().body, `${theirs}Build it\n\n${closed}`);
  await back();
  let n = 0;
  hub.on = (args, go) => {
    const answer = go();
    if (args[1] === "edit") hub.rewrite(args[2], `Comment ${++n}\n${held}`);
    return answer;
  };
  await assert.rejects(again(), /pull\/2 leaves \S+issues\/1 open after its merge, since somebody wrote the old line back at each edit of the run\. Resume the run/);
  hub.on = null;
  await again();
  assert.equal(made().body, `Comment ${n}\n${closed}`);
});

test("a line about an issue that the words of the run only quote stays as a person wrote it", async () => {
  const other = url.replace("/1", "/999");
  const hub = shop();
  const put = () => pullRequest(cwd, "epic/abc", null, { title: "Work", body: () => `Example: \`Closes ${other}.\`\n\nCloses ${url}.`, closing: url }).run();
  const address = await put();
  const text = `Mine\nPart of ${other}.<!-- closes -->`;
  hub.rewrite(address, text);
  await put();
  assert.equal(hub.pulls[0].body, text);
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
