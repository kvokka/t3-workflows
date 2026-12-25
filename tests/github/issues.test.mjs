// The issues of a run: opened once, known by proof through a lost reply, a copied marker and a lost store, kept under their
// parent and closed. What a run reads and writes on one: github.test.mjs.
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { fakeGitHub } from "../support/github.mjs";
import { keepSettings, loseRecords, signedIssue } from "../support/records.mjs";
import { records, refused } from "../support/runtime.mjs";

const { marker } = await import("../../workflows/src/github/gh.mjs");
const { abandon, close, foundIssue, ownIssue, subIssue } = await import("../../workflows/src/github/issues.mjs");
const { issueMade, recordsKey } = await import("../../workflows/src/github/proven.mjs");
const { madeAs } = await import("../../workflows/src/github/proof.mjs");

beforeEach(() => records.clear());
const cwd = "/o/shop";
const url = "https://github.com/o/shop/issues/1";
const task = marker("epic", "abc", "api");
const quoted = `${task}\n\n${marker("epic", "def", "web")}\r\n`;
const end = marker("epic", "abc", "end", "cancelled");
// GitHub with the issue `url`, whose comments come 100 at a time, as the real one gives them.
const shop = () => {
  const hub = fakeGitHub("https://github.com/o/shop");
  hub.issue(url, { title: "Goal", body: "Goal body" });
  hub.on = (args, go) => {
    const answer = go();
    if (!args.join(" ").includes("comments(first:")) return answer;
    const from = Number(args.find((a) => a.startsWith("cursor="))?.slice(7) ?? 0);
    const { resource } = answer.data;
    const { nodes } = resource.comments;
    const pageInfo = { hasNextPage: nodes.length > from + 100, endCursor: String(from + 100) };
    return { data: { resource: { ...resource, comments: { nodes: nodes.slice(from, from + 100), pageInfo } } } };
  };
  return hub;
};

test("an issue is known as a run's by its address and its marker: a copy proves nothing, and people may rewrite the rest", async () => {
  const hub = shop();
  keepSettings("run", "/keys/ours");
  const real = await subIssue("run", cwd, url, task, "Work", "Build it").run();
  const { body } = hub.issues.get(real);
  const copy = hub.issue(`${hub.url}/issues/9`, { body, viewerDidAuthor: true, forged: true });
  const mark = (issue, identity = "/keys/ours") => madeAs(issue.url, issue, identity).run();
  const rewritten = { ...hub.issues.get(real), body: body.replace("Build it", "Build it in blue").replaceAll("\n", "\r\n") };
  const other = { ...hub.issues.get(real), body: body.replace("epic abc", "epic def") };
  // The word of the store holds whatever the text says. A T3 without it needs the marker with its signature.
  for (const issue of [rewritten, other, { ...other, body: "" }]) assert.equal(await mark(issue), task);
  // Nor does a run open a second issue when people wrote below the hidden line or removed it.
  for (const text of [`${body}\n\nThe owner: in blue, please.`, "Rewritten"]) {
    hub.issues.get(real).body = text;
    assert.equal((await foundIssue(cwd, task, null).run()).url, real);
  }
  hub.issues.get(real).body = body;
  assert.equal(await mark(copy), "");
  assert.equal((await foundIssue(cwd, task, "/keys/ours").run()).url, real);
  loseRecords();
  const below = { ...rewritten, body: `A word before.\n${rewritten.body}\n\nAnd one after.` };
  assert.deepEqual([await mark(rewritten), await mark(below), await mark(other), await mark({ ...rewritten, viewerDidAuthor: false }), await mark(copy)], [task, task, "", "", ""]);
  assert.equal((await foundIssue(cwd, task, "/keys/ours").run()).url, real);
  // Without proof of either a person has to look.
  await assert.rejects(foundIssue(cwd, task, null).run(), (cause) => [real, copy.url].every((address) => cause.message.includes(address)));
});

test("an issue whose creation lost its reply is known by the word sent with it, and a marker copied into an older one takes nothing", async () => {
  const hub = shop();
  keepSettings("run", "/keys/ours");
  const other = hub.issue(`${hub.url}/issues/2`, { title: "Mine", body: "Untouched", viewerDidAuthor: true, forged: true });
  const start = () => subIssue("run", cwd, url, task, "Work", "Build it").run();
  hub.on = (args, go) => args[1] === "create" ? (go(), refused("reply lost")) : go();
  await assert.rejects(start(), /reply lost/);
  const real = hub.issues.get(`${hub.url}/issues/3`);
  other.body += `\n\n${real.body.split("\n").at(-1)}`;
  const before = structuredClone([...hub.issues]);
  hub.on = null;
  // The one with the word could itself be a copy of the other by now, so a person has to look.
  await assert.rejects(start(), (cause) => [real.url, other.url].every((address) => cause.message.includes(address)));
  assert.deepEqual([...hub.issues], before);
  other.body = "Untouched";
  assert.equal(await start(), real.url);
  assert.deepEqual([other.title, other.body, other.parent], ["Mine", "Untouched", null]);
  assert.deepEqual([real.parent, hub.issues.size], [url, 3]);
  assert.match(real.body, /^<!-- proof \S+ -->\nBuild it\n\n<!-- t3 epic abc api -->$/);
  assert.deepEqual([...records.keys()].filter((key) => key.startsWith("issue-beginnings/")), []);
  loseRecords();
  assert.deepEqual([await madeAs(real.url, real, "/keys/ours").run(), await madeAs(other.url, other, "/keys/ours").run()], [task, ""]);
});

test("where an issue only claims to be a run's, nothing is opened or changed until a person has looked at it", async () => {
  // The marker stood there before the run began, or its request got lost and the marker of a later attempt was copied.
  for (const lost of [false, true]) {
    records.clear();
    const hub = shop();
    const other = hub.issue(`${hub.url}/issues/2`, { title: "Mine", body: "Untouched", viewerDidAuthor: true, forged: true });
    const start = () => subIssue("run", cwd, url, task, "Work", "Build it").run();
    if (lost) {
      hub.on = (args, go) => args[1] === "create" ? refused("request lost") : go();
      await assert.rejects(start(), /request lost/);
      hub.on = null;
    }
    other.body += `\n\n${task}`;
    const before = structuredClone([...hub.issues]);
    await assert.rejects(start(), /cannot prove which issue a run made under the hidden line <!-- t3 epic abc api -->\. It stands in \S+\/issues\/2\. Nothing was opened or changed\. Take that line/);
    assert.deepEqual([...hub.issues], before);
    other.body = "Untouched";
    assert.equal(await start(), `${hub.url}/issues/3`);
    assert.equal(other.parent, null);
  }
  // A copy of the whole text, the word of the creation included, leaves both alone.
  records.clear();
  const hub = shop();
  hub.on = (args, go) => args[1] === "create" ? (go(), refused("reply lost")) : go();
  await assert.rejects(ownIssue("run", cwd, task, "Work", "Body").run(), /reply lost/);
  hub.on = null;
  const real = hub.issues.get(`${hub.url}/issues/2`);
  const copy = hub.issue(`${hub.url}/issues/3`, { body: real.body, viewerDidAuthor: true, forged: true });
  await assert.rejects(ownIssue("run", cwd, task, "Work", "Body").run(), (cause) => [real.url, copy.url].every((address) => cause.message.includes(address)));
  copy.body = "Mine";
  const { url: found, body } = await ownIssue("run", cwd, task, "Work", "Body").run();
  assert.deepEqual([found, body, real.body], [real.url, `Body\n\n${task}`, `Body\n\n${task}`]);
});

test("the word of a creation counts in the text an issue was created with alone: moved into another one, it leaves both to a person", async () => {
  const hub = shop();
  keepSettings("run", "/keys/ours");
  const other = hub.issue(`${hub.url}/issues/2`, { title: "Mine", body: "Untouched", viewerDidAuthor: true, forged: true });
  const start = () => subIssue("run", cwd, url, task, "Work", "Build it").run();
  hub.on = (args, go) => args[1] === "create" ? (go(), refused("reply lost")) : go();
  await assert.rejects(start(), /reply lost/);
  hub.on = null;
  const real = hub.issues.get(`${hub.url}/issues/3`);
  const [word] = real.body.match(/^<!-- begun .*$/m);
  const edit = (issue, body) => Object.assign(issue, { body, lastEditedAt: "2025-01-01T00:00:05Z" });
  // An issue opened with the whole text of the real one, which somebody edited then: with its lines and without them.
  for (const ours of [`Built\n\n${word}\n${task}`, `Built\n\n${task}`]) {
    Object.assign(other, { body: real.body, lastEditedAt: null });
    const { body } = real;
    edit(real, ours);
    await assert.rejects(start(), (cause) => [real.url, other.url].every((address) => cause.message.includes(address)));
    Object.assign(real, { body, lastEditedAt: null });
  }
  // The word alone, the word with the marker, and both still in the real one that somebody also edited.
  for (const [theirs, ours] of [[word, `Build it\n\n${task}`], [`${word}\n${task}`, "Build it"], [`${word}\n${task}`, `Built\n\n${word}\n${task}`]]) {
    edit(other, `Untouched\n\n${theirs}`);
    edit(real, ours);
    const before = structuredClone([...hub.issues]);
    await assert.rejects(start(), /cannot prove which issue a run made/);
    assert.deepEqual([[...hub.issues], records.has(recordsKey(other.url))], [before, false]);
  }
});

test("what a person writes right after an issue was opened stays, also a line that looks like the word of the creation", async () => {
  for (const identity of [null, "/keys/ours"]) {
    const hub = shop();
    records.clear();
    keepSettings("run", identity);
    hub.on = (args, go) => {
      const answer = go();
      const issue = hub.issues.get(answer);
      if (args[1] === "create") Object.assign(issue, { title: "Shop, first version", body: `For the fair.\n<!-- begun example -->\n${issue.body}` });
      return answer;
    };
    const { url: made, title } = await ownIssue("run", cwd, task, "Work", "Body").run();
    assert.equal(title, "Shop, first version");
    assert.deepEqual([hub.issues.get(made).title, hub.issues.get(made).body.replace(/^<!-- proof \S+ -->\n/, "")], [title, `For the fair.\n<!-- begun example -->\nBody\n\n${task}`]);
  }
});

test("a close repeated after a lost reply leaves an issue alone that a person has opened again", async () => {
  const hub = shop();
  const issue = hub.issues.get(url);
  hub.on = (args, go) => args[1] === "close" ? (go(), refused("reply lost")) : go();
  const finish = () => close("run", cwd, url, end, "Done", "completed").run();
  await assert.rejects(finish(), /reply lost/);
  const closes = () => hub.calls.filter((line) => line.startsWith("issue close")).length;
  hub.on = null;
  // It is closed already, so nothing is left to do.
  assert.equal(await finish(), issue.comments[0].url);
  assert.equal(closes(), 1);
  hub.reopen(url);
  assert.equal(await finish(), issue.comments[0].url);
  assert.deepEqual([closes(), issue.state, issue.comments.length], [1, "OPEN", 1]);
  // This time the request gets lost. The reopening came before the comment, so the issue still has to close.
  const later = () => close("run", cwd, url, marker("epic", "def", "end", "passed"), "Done again", "completed").run();
  hub.on = (args, go) => args[1] === "close" ? refused("request lost") : go();
  await assert.rejects(later(), /request lost/);
  hub.on = null;
  await later();
  assert.deepEqual([closes(), issue.state, issue.comments.length], [3, "CLOSED", 2]);
});

test("the task of an epic in another repository closes also when its first close got lost", async () => {
  const hub = shop();
  const task2 = hub.issue("https://github.com/o/api/issues/4", { parent: url, body: task, viewerDidAuthor: true });
  const end2 = () => abandon("run", cwd, url, end, "abc", "Stopped").run();
  hub.on = (args, go) => args[1] === "close" ? refused("request lost") : go();
  await assert.rejects(end2(), /request lost/);
  hub.on = null;
  assert.deepEqual(await end2(), [task2.url]);
  assert.equal(task2.stateReason, "NOT_PLANNED");
});

test("the first edit of a new issue takes the word out also when it has to be repeated", async () => {
  const hub = shop();
  const open = () => ownIssue("run", cwd, task, "Work", "Body").run();
  hub.on = (args, go) => args[1] === "edit" ? refused("offline") : go();
  await assert.rejects(open(), /offline/);
  hub.on = null;
  const { url: made } = await open();
  assert.equal(hub.issues.get(made).body, `Body\n\n${task}`);
  assert.deepEqual([...records.keys()].filter((key) => key.startsWith("issue-beginnings/")), []);
});

test("a new server finds a signed issue without a look at the pages behind it", async () => {
  const hub = fakeGitHub("https://github.com/o/shop");
  for (let n = 0; n < 250; n++) hub.issue(`${hub.url}/issues/${n + 1}`, { body: quoted });
  const address = `${hub.url}/issues/251`;
  hub.issue(address, { body: signedIssue("/keys/ours", address, task), viewerDidAuthor: true, forged: true });
  assert.equal((await foundIssue(cwd, task, "/keys/ours").run()).url, address);
  assert.equal(hub.calls.filter((line) => line.includes("issues(first:")).length, 1);
});

test("an issue lies behind any number of newer ones: a run opens a second one only once the whole list shows none", async () => {
  for (const newer of [99, 100, 101, 250]) {
    const hub = fakeGitHub("https://github.com/o/shop");
    hub.issue(`${hub.url}/issues/1`, { body: task, viewerDidAuthor: true });
    for (let n = 0; n < newer; n++) hub.issue(`${hub.url}/issues/${n + 2}`, { body: n % 2 ? task : quoted });
    assert.equal((await ownIssue("run", cwd, task, "Work", "Body").run()).url, `${hub.url}/issues/1`, `${newer} newer`);
    assert.equal(await subIssue("run", cwd, `${hub.url}/issues/2`, task, "Work", "Body").run(), `${hub.url}/issues/1`);
    assert.equal(hub.calls.filter((line) => line.startsWith("issue create")).length, 0);
  }
});

test("a list of issues that breaks off allows no new one, and an empty page with a next one is no end", async () => {
  const hub = fakeGitHub("https://github.com/o/shop");
  // T3 lost its store, so the list has to show the issue. Its signature proves it.
  const address = `${hub.url}/issues/1`;
  const real = hub.issue(address, { body: signedIssue("/keys/ours", address, task), viewerDidAuthor: true, forged: true });
  const pages = (...answers) => {
    hub.on = (args, go) => args.join(" ").includes("issues(first:") ? answers.shift() ?? assert.fail("one page too many") : go();
  };
  const page = (nodes, hasNextPage, endCursor) => ({ data: { repository: { issues: { nodes, pageInfo: { hasNextPage, endCursor } } } } });
  pages(page([], true, "a"), page([real], false, null));
  assert.equal((await foundIssue(cwd, task, "/keys/ours").run()).url, real.url);
  for (const answers of [[page([], true, null)], [page([], true, "a"), page([], true, "a")], [page([], true, "a"), refused("HTTP 502")]]) {
    pages(...answers);
    await assert.rejects(ownIssue("run", cwd, task, "Work", "Body").run(), /no next page|502/);
  }
  assert.equal(hub.calls.filter((line) => line.startsWith("issue create")).length, 0);
});

test("a task's issue is the run's own whose body still ends in its marker", async () => {
  const hub = shop();
  hub.issue("real", { body: task, viewerDidAuthor: true });
  hub.issue("quote", { body: quoted, viewerDidAuthor: true });
  hub.issue("fake", { body: task });
  assert.equal((await foundIssue(cwd, task).run()).url, "real");
  assert.equal(await foundIssue(cwd, marker("epic", "abc", "cli")).run(), undefined);
});

test("abandoning an epic closes only the open issues the run made for that epic", async () => {
  const hub = shop();
  const part = (address, body, fields) => hub.issue(address, { parent: url, body, viewerDidAuthor: true, ...fields });
  part("real", task);
  part("other epic", quoted);
  part("a quote", `> ${task}`);
  part("a record", marker("epic", "abc", "end", "passed"));
  part("a longer id", marker("epic", "abcd", "web"));
  part("a stranger's", task, { viewerDidAuthor: false });
  part("a copy", task, { forged: true });
  part("closed", task, { state: "CLOSED", stateReason: "COMPLETED" });
  assert.deepEqual(await abandon("run", cwd, url, end, "abc", "Stopped").run(), ["real"]);
  assert.deepEqual([...hub.issues.values()].filter((i) => i.stateReason === "NOT_PLANNED").map((i) => i.url), ["real"]);
  for (const address of [url, "real"]) assert.match(hub.issues.get(address).comments.at(-1).body, /^Stopped\n\n<!-- t3 epic abc end cancelled -->$/);
});

test("a task's issue under another parent is refused, and one that nobody attached yet is attached before it is edited", async () => {
  const hub = shop();
  const real = hub.issue("real", { title: "Old", body: task, viewerDidAuthor: true, parent: "other" });
  const update = () => subIssue("run", cwd, url, task, "Title", "Task").run();
  await assert.rejects(update(), /sub-issue of/);
  real.parent = null; // the run stopped before it attached the issue
  hub.on = (args, go) => {
    if (!args.join(" ").includes("addSubIssue(")) return go();
    assert.match(args.join(" "), /replaceParent: false/); // someone may give it a parent since it was read
    return refused("already has a parent");
  };
  await assert.rejects(update(), /already has a parent/);
  assert.equal(real.title, "Old");
  hub.on = null;
  assert.equal(await update(), "real");
  assert.deepEqual([real.parent, real.title, real.body], [url, "Title", `Task\n\n${task}`]);
});

test("a task whose attachment lost its reply is known as the run's own already", async () => {
  const hub = shop();
  hub.on = (args, go) => {
    const answer = go();
    return args.join(" ").includes("addSubIssue(") ? refused("reply lost") : answer;
  };
  await assert.rejects(subIssue("run", cwd, url, task, "Title", "Task").run(), /reply lost/);
  const [, made] = [...hub.issues.values()];
  assert.equal(made.parent, url);
  assert.equal(await madeAs(made.url, made, null).run(), task);
});

test("a task keeps one issue and its signature whatever people wrote around the hidden lines and however the origin spells its name", async () => {
  const hub = shop();
  keepSettings("run", "/keys/ours");
  keepSettings("keyless", null);
  const real = await subIssue("run", cwd, url, task, "Title", "Task").run();
  const issue = hub.issues.get(real);
  const update = (run, body, from = cwd) => subIssue(run, from, url, task, "Title", body).run();
  const around = () => { issue.body = `From the owner.\n${issue.body}\n\nThanks.`; };
  issue.body = "Rewritten";
  assert.equal(await update("run", "Task", "/O/Shop"), real);
  const records = [[recordsKey("https://github.com/Octo/Shop/issues/2"), { digests: [], mark: task }]];
  for (const [target, found] of [["octo/shop", "https://github.com/Octo/Shop/issues/2"], ["octo/shop-api", undefined], ["git.example.org/octo/shop", undefined]])
    assert.equal(issueMade(records, target, task), found);
  for (const [run, lost] of [["run", false], ["keyless", false], ["run", true]]) {
    around();
    if (lost) loseRecords();
    assert.equal(await update(run, `Task of ${run}, ${lost}`), real);
    assert.equal(issue.body.match(/<!-- proof /g).length, 1);
    assert.match(issue.body, new RegExp(`^<!-- proof \\S+ -->\nTask of ${run}, ${lost}\n`));
  }
  loseRecords();
  assert.equal(await madeAs(real, issue, "/keys/ours").run(), task);
  assert.equal([...hub.issues.values()].length, 2);
});
