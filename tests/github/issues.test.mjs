// The issues of a run: opened once, known by proof through a lost reply, a copied marker and a lost store, kept under their
// parent and closed. What a run reads and writes on one: github.test.mjs.
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { fakeGitHub } from "../support/github.mjs";
import { keepSettings, loseRecords, signedIssue } from "../support/records.mjs";
import { records, refused } from "../support/runtime.mjs";

const { marker } = await import("../../workflows/src/github/gh.mjs");
const { abandon, close, closeTasks, foundIssue, ownIssue, subIssue } = await import("../../workflows/src/github/issues.mjs");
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

// `shop` with the issue 2 of somebody else and, once `start` lost the reply to its creation, the run's own issue 3. A later
// `start` answers as GitHub does. `before(hub)` happens right before the creation.
const cutOff = async (open = (text = "Build it") => subIssue("run", cwd, url, task, "Work", text).run(), before = () => {}) => {
  records.clear();
  const hub = shop();
  keepSettings("run", "/keys/ours");
  const other = hub.issue(`${hub.url}/issues/2`, { title: "Mine", body: "Untouched", viewerDidAuthor: true, forged: true });
  const { on } = hub;
  hub.on = (args, go) => args[1] === "create" ? (before(hub), go(), refused("reply lost")) : go();
  await assert.rejects(open(), /reply lost/);
  hub.on = on;
  return { hub, other, real: [...hub.issues.values()].at(-1), start: open };
};
const signed = (text) => new RegExp(`^<!-- proof \\S+ -->\n${text}\n\n<!-- t3 epic abc api -->$`);

test("an issue whose creation lost its reply is known by the text it was created with, whatever people made of it, of others and of copies since", async () => {
  const lines = ({ body }) => body.split("\n").slice(-2).join("\n");
  for (const [what, change, text] of [
    ["nothing changed", () => {}, "Build it"],
    ["an older issue got the marker", ({ hub, other }) => hub.rewrite(other.url, `Untouched\n\n${task}`), "Build it"],
    ["an older issue got both lines", ({ hub, other, real }) => hub.rewrite(other.url, `Untouched\n\n${lines(real)}`), "Build it"],
    ["a copy", ({ copy }) => copy(), "Build it"],
    ["rewritten", ({ hub, real }) => hub.rewrite(real.url, "Updated by the owner"), "Updated by the owner"],
    ["rewritten beside a copy", ({ hub, real, copy }) => { copy(); hub.rewrite(real.url, "Updated by the owner"); }, "Updated by the owner"],
    ["rewritten around the lines", ({ hub, real, copy }) => { copy(); hub.rewrite(real.url, `Built\n\n${lines(real)}`); }, "Built"],
    ["the marker cut out, the lines moved to an older issue", ({ hub, other, real }) => { hub.rewrite(other.url, lines(real)); hub.rewrite(real.url, real.body.replace(`\n${task}`, "")); }, "Build it"],
  ]) {
    const scene = await cutOff();
    const { hub, other, real, start } = scene;
    const copy = () => hub.issue(`${hub.url}/issues/4`, { title: "Work", body: real.body, viewerDidAuthor: true, forged: true });
    change({ ...scene, copy });
    const others = () => structuredClone([...hub.issues.values()].filter((issue) => ![url, real.url].includes(issue.url)));
    const before = others();
    assert.equal(await start(), real.url, what);
    assert.deepEqual([others(), real.parent, real.title], [before, url, "Work"], what);
    assert.match(real.body, signed(text), what);
    assert.deepEqual([...records.keys()].filter((key) => key.startsWith("issue-beginnings/")), [], what);
    loseRecords();
    for (const issue of hub.issues.values()) assert.equal(await madeAs(issue.url, issue, "/keys/ours").run(), issue === real ? task : "", `${what}: ${issue.url}`);
    assert.ok(!hub.issues.has(`${hub.url}/issues/5`) && other.parent === null, what);
  }
});

test("a program's own issue is found in the same way, and a task planned anew meanwhile gets its new text", async () => {
  const own = await cutOff(() => ownIssue("run", cwd, task, "Work", "Body").run());
  own.hub.issue(`${own.hub.url}/issues/4`, { body: own.real.body, viewerDidAuthor: true, forged: true });
  own.hub.rewrite(own.real.url, "Updated by the owner");
  assert.equal((await own.start()).url, own.real.url);
  assert.match(own.real.body, signed("Updated by the owner"));
  const { real, start } = await cutOff();
  assert.equal(await start("Build another one"), real.url);
  assert.match(real.body, signed("Build another one"));
});

test("where GitHub no longer shows the first text of an issue that could be the run's, nothing is opened or changed until a person decides", async () => {
  const { hub, real, start } = await cutOff();
  hub.rewrite(real.url, "Updated by the owner");
  const text = real.created;
  // The history of the real one lost its beginning, once alone and once beside a copy.
  for (const copies of [0, 1]) {
    if (copies) hub.issue(`${hub.url}/issues/4`, { body: text, viewerDidAuthor: true, forged: true });
    for (const lost of [{ created: null }, { cut: true }]) {
      Object.assign(real, { created: text, cut: false }, lost);
      const before = structuredClone([...hub.issues]);
      await assert.rejects(start(), /cannot tell whether a run made \S+\/issues\/3 under the hidden line <!-- t3 epic abc api -->.*t3 workflow store delete 'issue-beginnings\/[^' ]+'/);
      assert.deepEqual([...hub.issues], before);
    }
  }
  Object.assign(real, { created: text, cut: false });
  // Neither one that is newer than the run's, nor one that began without a text or belongs to another task, is in its way.
  hub.issue(`${hub.url}/issues/5`, { body: "Mine", viewerDidAuthor: true, forged: true, created: null, lastEditedAt: "now" });
  assert.equal(await start(), real.url);
  const filled = await cutOff(undefined, (hub) => hub.issue(`${hub.url}/issues/3`, { body: "Filled in later", viewerDidAuthor: true, forged: true, created: "", lastEditedAt: "now" }));
  assert.equal(await filled.start(), `${filled.hub.url}/issues/4`);
  const next = await cutOff();
  next.hub.on = (args, go) => args[1] === "create" ? refused("request lost") : go();
  const web = marker("epic", "abc", "web");
  const open = () => subIssue("run", cwd, url, web, "Work", "Show it").run();
  await assert.rejects(open(), /request lost/);
  next.hub.on = null;
  await next.start(); // which edits its own issue
  Object.assign(next.real, { created: null });
  assert.equal(await open(), `${next.hub.url}/issues/4`);
  // The command from the message lets the run open one.
  const last = await cutOff();
  last.hub.rewrite(last.real.url, "Mine");
  last.real.created = null;
  const [, key] = await last.start().then(assert.fail, ({ message }) => /delete '([^']+)'/.exec(message));
  assert.ok(records.delete(key));
  assert.equal(await last.start(), `${last.hub.url}/issues/4`);
  assert.deepEqual([last.real.body, last.real.parent], ["Mine", null]);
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
    hub.rewrite(other.url, `Untouched\n\n${task}`);
    const before = structuredClone([...hub.issues]);
    await assert.rejects(start(), /cannot prove which issue a run made under the hidden line <!-- t3 epic abc api -->\. It stands in \S+\/issues\/2\. Nothing was opened or changed\. Take that line/);
    assert.deepEqual([...hub.issues], before);
    hub.rewrite(other.url, "Untouched");
    assert.equal(await start(), `${hub.url}/issues/3`);
    assert.equal(other.parent, null);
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
      if (args[1] === "create") hub.rewrite(answer, `For the fair.\n<!-- begun example -->\n${issue.body}`).title = "Shop, first version";
      return answer;
    };
    const { url: made, title } = await ownIssue("run", cwd, task, "Work", "Body").run();
    const under = await subIssue("run", cwd, url, marker("epic", "abc", "web"), "Work", "Body").run();
    assert.equal(title, "Shop, first version");
    for (const [address, mark] of [[made, task], [under, marker("epic", "abc", "web")]])
      assert.deepEqual([hub.issues.get(address).title, hub.issues.get(address).body.replace(/^<!-- proof \S+ -->\n/, "")], [title, `For the fair.\n<!-- begun example -->\nBody\n\n${mark}`]);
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

test("a step that closes several tasks leaves one alone that somebody reopened before the step came to its end", async () => {
  for (const change of ["none", "edited", "deleted"]) {
    records.clear();
    const hub = shop();
    const { on } = hub;
    const [one, two] = ["api", "web"].map((name, i) => hub.issue(`${hub.url}/issues/${i + 2}`, { parent: url, body: marker("epic", "abc", name), viewerDidAuthor: true }));
    const finish = () => closeTasks("run", cwd, url, end, "abc", "A new epic goes on").run();
    hub.on = (args, go) => args[1] === "close" && args[2] === two.url ? refused("offline") : on(args, go);
    await assert.rejects(finish(), /offline/);
    hub.on = on;
    hub.reopen(one.url);
    const [said] = one.comments;
    if (change === "edited") Object.assign(said, { body: "I go on with this one", lastEditedAt: "now" });
    if (change === "deleted") Object.assign(one, { comments: [], events: one.events.filter((event) => event.url !== said.url) });
    await finish();
    assert.deepEqual([one.state, two.state], ["OPEN", "CLOSED"], change);
    assert.deepEqual([...records.keys()].filter((key) => key.startsWith("issue-closes/")), []);
  }
});

test("a close repeated after a lost reply leaves the reopened issue alone also when somebody edited or deleted its comment", async () => {
  for (const change of ["edited", "deleted"]) {
    records.clear();
    const hub = shop();
    const issue = hub.issues.get(url);
    const { on } = hub;
    hub.on = (args, go) => args[1] === "close" ? (go(), refused("reply lost")) : go();
    const finish = () => close("run", cwd, url, end, "Done", "completed").run();
    await assert.rejects(finish(), /reply lost/);
    hub.on = on;
    hub.reopen(url);
    const [said] = issue.comments;
    if (change === "edited") Object.assign(said, { body: "Not done, see below", lastEditedAt: "2025-01-01T01:00:00Z" });
    else {
      issue.comments.length = 0;
      issue.events = issue.events.filter((event) => event.url !== said.url);
    }
    // Without the comment nobody can tell on which side of it the issue was opened again, unless that is the newest event.
    assert.equal(await finish(), said.url);
    assert.deepEqual([issue.state, issue.comments.length, hub.calls.filter((line) => line.startsWith("issue close")).length], ["OPEN", change === "edited" ? 1 : 0, 1], change);
    assert.deepEqual([...records.keys()].filter((key) => key.startsWith("issue-closes/")), []);
  }
});

test("a close repeated after any number of later comments looks back to its own one, and closes nothing where GitHub does not show it", async () => {
  const done = marker("epic", "abc", "end", "passed");
  const closed = (hub) => hub.calls.filter((line) => line.startsWith("issue close")).length;
  for (const later of [0, 98, 99, 100, 101, 250])
    for (const lost of ["reply", "request"]) {
      records.clear();
      const hub = shop();
      const { on } = hub;
      hub.comment(url, "Before", { author: { login: "owner" }, viewerDidAuthor: false });
      hub.on = (args, go) => args[1] === "close" ? (lost === "reply" && go(), refused("offline")) : go();
      const finish = () => close("run", cwd, url, done, "Done", "completed").run();
      await assert.rejects(finish(), /offline/);
      const [, said] = hub.issues.get(url).comments;
      if (lost === "reply") hub.reopen(url);
      for (let n = 0; n < later; n++) hub.comment(url, `Later ${n}`, { author: { login: "owner" }, viewerDidAuthor: false });
      // A page that cannot be read, and a history without that comment, decide nothing.
      const pages = Math.ceil((later + 1) / 100);
      for (const broken of lost === "reply" ? [] : [pages, "gone"]) {
        const { events } = hub.issues.get(url);
        let page = 0;
        hub.on = (args, go) => args.join(" ").includes("REOPENED_EVENT") && ++page === broken ? refused("HTTP 502") : on(args, go);
        if (broken === "gone") hub.issues.get(url).events = events.filter((event) => event.url !== said.url);
        await assert.rejects(finish(), broken === "gone" ? /does not show \S+#issuecomment-2 in the history of .* It stays open/ : /HTTP 502/);
        hub.issues.get(url).events = events;
        assert.deepEqual([closed(hub), hub.issues.get(url).state], [1, "OPEN"], `${later} later, ${broken}`);
      }
      hub.on = on;
      assert.equal(await finish(), said.url);
      assert.deepEqual([closed(hub), hub.issues.get(url).state], lost === "reply" ? [1, "OPEN"] : [2, "CLOSED"], `${later} later, ${lost} lost`);
    }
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

test("what a person writes into a new task stays also when the run knows the task already and still has to edit it", async () => {
  for (const cut of ["parent,id", "addSubIssue(", "issue edit"])
    for (const lost of ["request", "reply"]) {
      records.clear();
      const hub = shop();
      const { on } = hub;
      const start = (text = "Build it") => subIssue("run", cwd, url, task, "Work", text).run();
      hub.on = (args, go) => args.join(" ").includes(cut) ? (lost === "reply" && go(), refused("offline")) : on(args, go);
      await assert.rejects(start(), /offline/);
      hub.on = on;
      const made = [...hub.issues.values()].at(-1);
      hub.rewrite(made.url, `In blue, please.\n${made.body}`);
      assert.equal(await start(), made.url);
      assert.equal(made.body, `In blue, please.\nBuild it\n\n${task}`, `${lost} at ${cut}`);
      // From then on a new plan brings the text up to date.
      await start("Build another one");
      assert.equal(made.body, `Build another one\n\n${task}`);
    }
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
