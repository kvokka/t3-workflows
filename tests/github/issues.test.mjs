// The issues of a run: opened once, known by proof through a lost reply, a copied marker, a deleted issue and a lost store,
// and kept under their parent. What a run reads and writes on one: github.test.mjs, texts.test.mjs and closes.test.mjs.
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { fakeGitHub } from "../support/github.mjs";
import { keepSettings, loseRecords, signedIssue } from "../support/records.mjs";
import { records, refused } from "../support/runtime.mjs";

const { beginExecution, endExecution, watch } = await import("../../workflows/src/engine/executions.mjs");
const { marker } = await import("../../workflows/src/github/gh.mjs");
const { foundIssue, ownIssue, readRequest, subIssue } = await import("../../workflows/src/github/issues.mjs");
const { issuesMade, recordsKey } = await import("../../workflows/src/github/proven.mjs");
const { looseIssues, madeAs } = await import("../../workflows/src/github/proof.mjs");

beforeEach(() => records.clear());
const cwd = "/o/shop";
const url = "https://github.com/o/shop/issues/1";
const task = marker("epic", "abc", "api");
const quoted = `${task}\n\n${marker("epic", "def", "web")}\r\n`;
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
const cutOff = async (open = (text = "Build it", title = "Work") => subIssue("run", cwd, url, task, title, text).run(), before = () => {}) => {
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
  for (const [text, title] of [["Build another one", "Work"], ["Build it", "Other work"]]) {
    const { real, start } = await cutOff();
    assert.equal(await start(text, title), real.url);
    assert.match(real.body, signed(text));
    assert.equal(real.title, title);
  }
});

test("a task whose issue somebody deleted or moved to another repository gets a new one, and keeps that also without its marker", async () => {
  // As of the ninth issue, the order of the numbers is another one than that of the keys in the store.
  for (const more of [0, 7]) {
    const { hub, real, start } = await cutOff(undefined, (hub) => { for (let n = 0; n < more; n++) hub.issue(`${hub.url}/issues/${n + 3}`, { body: "Of somebody else" }); });
    await start();
    // GitHub has nothing at the address of a gone issue, also after a move.
    const { on } = hub;
    const gone = new Set();
    hub.on = (args, go) => gone.has(args.find((arg) => arg.startsWith("url="))?.slice(4)) ? { data: { resource: null } } : on(args, go);
    let last = real.url;
    for (let n = 4 + more; n < 6 + more; n++) {
      gone.add(last);
      hub.remove(last);
      const next = `${hub.url}/issues/${n}`;
      // The number of the gone one stands in nobody's way, for the store knows whose it was.
      const { on: usual } = hub;
      hub.on = (args, go) => args[1] === "create" ? (go(), refused("reply lost")) : usual(args, go);
      await assert.rejects(start(), /reply lost/);
      hub.on = usual;
      for (let again = 0; again < 2; again++) assert.equal(await start(), next);
      assert.match(hub.issues.get(next).body, signed("Build it"));
      hub.rewrite(next, "My edit", "My title");
      // A copy without proof is no reason to take or to change anything.
      const copy = hub.issue(`${hub.url}/issues/900`, { title: "Work", body: `Build it\n\n${task}`, viewerDidAuthor: true, forged: true });
      const before = structuredClone([...hub.issues]);
      for (let again = 0; again < 2; again++) assert.equal(await start(), next);
      assert.equal((await foundIssue(cwd, task, "/keys/ours").run()).url, next);
      assert.deepEqual([...hub.issues], before);
      hub.issues.delete(copy.url);
      last = next;
    }
  }
});

test("a copy never takes the place of an issue that the run had made and could not finish", async () => {
  for (const identity of [null, "/keys/ours"])
    for (const open of [() => subIssue("run", cwd, url, task, "Work", "Build it").run(), () => ownIssue("run", cwd, task, "Work", "Build it").run()]) {
      records.clear();
      const hub = shop();
      keepSettings("run", identity);
      hub.on = (args, go) => args[1] === "edit" ? refused("offline") : go();
      await assert.rejects(open(), /offline/);
      hub.on = null;
      const { url: made, body } = [...hub.issues.values()].at(-1);
      const copy = hub.issue(`${hub.url}/issues/3`, { title: "Work", body, viewerDidAuthor: true, forged: true });
      hub.remove(made);
      const before = structuredClone(copy);
      await assert.rejects(open(), /cannot tell whether a run made \S+\/issues\/3 .* GitHub shows nothing at the earlier number 2, where/);
      assert.deepEqual(copy, before);
    }
});

test("a run takes no task from a pull request, which GitHub also gives by the address of an issue", async () => {
  const hub = shop();
  hub.on = (args, go) => args.includes(`url=${url}`) ? { data: { resource: { ...hub.issues.get(url), url: `${hub.url}/pull/1` } } } : go();
  await assert.rejects(readRequest(cwd, url).run(), /^Error: https:\/\/github\.com\/o\/shop\/pull\/1 is no issue of o\/shop/);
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

test("a copy of an issue that somebody deleted is not taken for it, while a pull request or a discussion in between stands in nobody's way", async () => {
  for (const between of [0, 1, 250]) {
    const later = between ? 101 : 0; // discussions since, more than GitHub lists at once
    const { hub, real, start } = await cutOff(undefined, (hub) => {
      // They came after the run had looked for the newest issue, and before the issue of the run.
      for (let n = 3; n < 3 + between; n++) if (n % 3) hub.pulls.push({ url: `${hub.url}/pull/${n}` }); else hub.discussions.push(n);
      if (between) hub.issue(`${hub.url}/issues/${3 + between}`, { body: "Of somebody else" });
    });
    const copy = hub.issue(`${hub.url}/issues/900`, { title: "Work", body: real.body, viewerDidAuthor: true, forged: true });
    for (let n = 0; n < later; n++) hub.discussions.push(1000 + n);
    if (between !== 250) {
      const number = Number(real.url.split("/").at(-1));
      hub.remove(real.url);
      const before = structuredClone([...hub.issues]);
      const said = await start().then(assert.fail, ({ message }) => message);
      assert.match(said, new RegExp(`cannot tell whether a run made \\S+/issues/900 under the hidden line <!-- t3 epic abc api --> or somebody copied it, since GitHub shows nothing at the earlier numbers from ${number} to 899,`));
      assert.deepEqual([[...hub.issues], hub.calls.some((line) => line.startsWith("issue edit"))], [before, false]);
      // A person can say that it is the run's all the same, or let the run open another one.
      const [, key, value] = /t3 workflow store set '([^']+)' '([^']+)'/.exec(said);
      const [, pending] = /t3 workflow store delete '([^']+)'/.exec(said);
      if (between) records.set(key, JSON.parse(value));
      else {
        hub.rewrite(copy.url, "Mine");
        records.delete(pending);
      }
      assert.equal(await start(), between ? copy.url : `${hub.url}/issues/901`);
      assert.equal(copy.parent, between ? url : null);
      continue;
    }
    assert.equal(await start(), real.url);
    assert.deepEqual([copy.parent, copy.body], [null, real.created]);
  }
});

test("the issue of a creation is found also when the workflows have another account by now, and a copy under the new one is not", async () => {
  const { hub, real, start } = await cutOff();
  real.viewerDidAuthor = false;
  const copy = hub.issue(`${hub.url}/issues/4`, { body: real.body, viewerDidAuthor: true, forged: true });
  assert.equal(await start(), real.url);
  assert.equal(copy.parent, null);
});

test("one deleted number is enough for doubt, and a request that never arrived leaves none", async () => {
  const { hub, real, start } = await cutOff(undefined, (hub) => hub.issue(`${hub.url}/issues/3`, { body: "Of somebody else" }));
  hub.remove(`${hub.url}/issues/3`);
  await assert.rejects(start(), /cannot tell whether a run made \S+\/issues\/4 .* GitHub shows nothing at the earlier number 3, where/);
  assert.equal(real.parent, null);
  const lost = await cutOff();
  lost.hub.remove(lost.real.url);
  assert.equal(await lost.start(), `${lost.hub.url}/issues/4`);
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
  for (const answers of [[page([], true, null)], [page([], true, "a"), page([], true, "a")], [page([], true, "a"), ...Array(3).fill(refused("HTTP 502"))]]) {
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

test("a retry attaches a task that never came to its parent, and leaves one that a person has detached since", async () => {
  // How the first attempt ends, by the call that attaches (`go`) and what follows the end of the step.
  for (const [what, lose, times] of [
    ["the request got lost", () => refused("connection cut"), 1],
    ["the reply got lost", (go) => (go(), refused("connection cut")), 0],
    ["the reply got lost for a moment", (go, detach) => (go(), detach(), refused("HTTP 503: Service Unavailable")), 0],
    ["T3 lost the result", (go) => go(), 0],
  ]) {
    records.clear();
    const hub = shop();
    const made = () => [...hub.issues.values()][1], detach = () => { made().parent = null; };
    const attached = (args) => args.join(" ").includes("addSubIssue(");
    hub.on = (args, go) => attached(args) ? lose(go, detach) : go();
    await subIssue("run", cwd, url, task, "Title", "Task").run().catch(({ message }) => assert.match(message, /connection cut/));
    detach();
    let again = 0;
    hub.on = (args, go) => { if (attached(args)) again++; return go(); };
    for (let i = 0; i < 2; i++) assert.equal(await subIssue("run", cwd, url, task, "Title", "Task").run(), made().url);
    assert.deepEqual([again, made().parent], [times, times ? url : null], what);
    assert.deepEqual([made().title, made().body, hub.issues.size], ["Title", `Task\n\n${task}`, 2], what);
    assert.deepEqual(await looseIssues(() => true).run(), [], what);
  }
});

test("a task stays as it is while GitHub can't say whether it has had a parent", async () => {
  const hub = shop();
  const real = hub.issue("real", { title: "Old", body: task, viewerDidAuthor: true });
  for (const answer of [refused("offline"), { data: { resource: null } }, { data: { resource: { url: "real", timelineItems: null } } }]) {
    hub.on = (args, go) => args.join(" ").includes("PARENT_ISSUE_ADDED_EVENT") ? answer : go();
    await assert.rejects(subIssue("run", cwd, url, task, "Title", "Task").run(), /offline|No issue at real|whether real has had a parent/);
    assert.deepEqual([real.parent, real.title, real.body], [null, "Old", task]);
  }
  hub.on = null;
  await subIssue("run", cwd, url, task, "Title", "Task").run();
  assert.deepEqual([real.parent, real.title], [url, "Title"]);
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
  const records = [[recordsKey("https://github.com/Octo/Shop/issues/2"), { mark: task }]];
  for (const [target, found] of [["Octo/shop", ["https://github.com/octo/shop/issues/2"]], ["octo/shop-api", []], ["git.example.org/octo/shop", []]])
    assert.deepEqual(issuesMade(records, target, task), found);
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

test("a request for an issue goes out again after a failure of GitHub only while somebody wants the work", async () => {
  const hub = shop();
  let closed = false;
  beginExecution("run");
  watch("run", url, Effect.sync(() => closed), () => new Error("closed"));
  try {
    const { on } = hub;
    hub.on = (args, go) => args[1] === "create" ? (closed = true, refused("HTTP 503: Service Unavailable")) : on(args, go);
    const open = () => subIssue("run", cwd, url, task, "Work", "Build it").run();
    await assert.rejects(open(), /closed/);
    assert.equal(hub.issues.size, 1);
    closed = false;
    hub.on = on;
    assert.ok(hub.issues.has(await open()));
  } finally {
    endExecution("run");
  }
});
