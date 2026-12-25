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

test("a pull request that goes back to draft keeps what a person writes at the moment of that edit, and closes no issue", async () => {
  const { hub, put, made } = started("pull");
  await put({ body: `Build it\n\nCloses ${url}.` });
  const pulls = [{ path: cwd, head: made().headRefOid = "abc", url: made().url }];
  await setPulls("run", "epic/abc", pulls).run();
  hub.on = (args, go) => {
    if (args[1] === "edit") hub.rewrite(made().url, `In blue, please.\n\nCloses ${url}.`, "My title"), hub.on = null;
    return go();
  };
  await setPulls("run", "epic/abc", pulls, url).run();
  assert.deepEqual([made().isDraft, made().title, made().body], [true, "My title", `In blue, please.\n\nPart of ${url}.`]);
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
        await assert.rejects(open(), /issues\/2 has no room for what the run has to add\. Nothing changed there\. Shorten its text, then resume the run/);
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
}
