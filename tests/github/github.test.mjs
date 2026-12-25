// What a run reads of an issue and writes there: comments, markers, tasks under their parent, and texts within the limits.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { beforeEach, test } from "node:test";
import { fakeGitHub } from "../support/github.mjs";
import { keepSettings, loseRecords, signedBody, signedIssue } from "../support/records.mjs";
import { records, refused } from "../support/runtime.mjs";

const { readAsked } = await import("../../workflows/src/commands/commands.mjs");
const { acknowledge, comment, fresh, issueComments, ownRecords, unread } = await import("../../workflows/src/github/comments.mjs");
const { BODY_LIMIT, marked, marker } = await import("../../workflows/src/github/gh.mjs");
const { abandon, close, foundIssue, ownIssue, sign, subIssue } = await import("../../workflows/src/github/issues.mjs");
const { mergeOrder, pullRequest } = await import("../../workflows/src/github/pulls.mjs");
const { digestOf, issueMade, recordsKey } = await import("../../workflows/src/github/proven.mjs");
const { madeAs } = await import("../../workflows/src/github/proof.mjs");
const { epicsIn } = await import("../../workflows/src/program/told.mjs");

beforeEach(() => records.clear());
const cwd = "/o/shop";
const url = "https://github.com/o/shop/issues/1";
const task = marker("epic", "abc", "api");
const quoted = `${task}\n\n${marker("epic", "def", "web")}\r\n`;
const end = marker("epic", "abc", "end", "cancelled");
const trusted = (login) => login === "owner";
const said = { viewerDidAuthor: false, author: { login: "owner" } };
const seen = [{ content: "THUMBS_UP", viewerHasReacted: true }, { content: "EYES", viewerHasReacted: true }];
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
const writes = (hub) => hub.calls.filter((line) => /^issue (?:edit|create|close|comment)|mutation/.test(line)).length;

test("repositories merge with a provider before its consumers, and those of a cycle in the order listed", () => {
  assert.deepEqual(mergeOrder(["platform", "web", "a", "b", "base"], [
    { provider: "a", consumers: ["b", "web"] },
    { provider: "b", consumers: ["a"] },
    { provider: "base", consumers: ["b"] },
  ]), ["platform", "base", "a", "b", "web"]);
});

test("of an issue's comments a run reads the trusted people's new ones: none it has seen, its own report, a stranger's, one a stranger edited or a command", () => {
  const c = (id, body, fields) => ({ id, url: `${url}#issuecomment-${id}`, body, viewerDidAuthor: false, createdAt: `2026-01-0${id}`,
    lastEditedAt: null, author: { login: "owner" }, userContentEdits: { nodes: [], pageInfo: { hasNextPage: false } }, reactionGroups: [{ content: "THUMBS_UP", viewerHasReacted: true }], ...fields });
  const edited = (...logins) => ({ lastEditedAt: "now", editor: { login: logins.at(-1) },
    userContentEdits: { nodes: logins.map((login) => ({ editor: { login } })), pageInfo: { hasNextPage: false } } });
  const { comments: read, remaining } = fresh([
    c(1, "read by an earlier run", { reactionGroups: seen }),
    c(2, `a run's own report\n\n${marker("program", "abc", "m1", "report")}`, { viewerDidAuthor: true }),
    c(3, "a passer-by", { author: { login: "stranger" } }),
    c(4, " new, from the owner "),
    c(5, "x".repeat(9000)),
    c(6, "/t3 stop"),
    c(7, "not what the owner wrote", edited("stranger", "owner")),
    c(8, "in this run's brief already"),
    c(9, "edited since it was read", { ...edited("owner"), reactionGroups: seen }),
  ], trusted, new Map([[1, digestOf("read by an earlier run")]]), new Set([`8/${digestOf("in this run's brief already")}`]));
  assert.deepEqual(read.map((r) => r.id), [4, 5, 9]);
  assert.equal(read[0].body, "new, from the owner");
  assert.equal(remaining, 0);
});

test("a marker is the last line of a comment: quoted or inside a sentence it marks nothing", () => {
  assert.deepEqual(epicsIn([quoted, `> ${task}`, marker("epic", "abc-suffix", "api")]), ["def"]);
  const hub = shop();
  const mention = hub.comment(url, `See ${task} for details`, { author: { login: "owner" } });
  assert.equal(fresh([mention], trusted).comments.length, 1);
});

test("a marker on an old page is found, and a run gets its unread comments a batch at a time, the oldest first", async () => {
  const hub = shop();
  hub.comment(url, "<!-- t3 epic abc started abc -->");
  const messages = Array.from({ length: 101 }, (_, n) => hub.comment(url, `message ${n}`, said));
  hub.comment(url, end, { viewerDidAuthor: false, author: { login: "stranger" } });
  assert.equal((await issueComments(cwd, url).run()).comments.nodes.length, 103);
  assert.equal((await readAsked(cwd, url, trusted).run()).found.id, "abc");
  const batch = await unread(cwd, url, "run").run();
  assert.equal(batch.remaining, 81);
  assert.deepEqual(batch.comments.map((c) => c.id), messages.slice(0, 20).map((c) => c.id));
});

test("a list of comments that stops without its next page is an error, never a short list", async () => {
  const hub = shop();
  hub.on = () => ({ data: { resource: { comments: { nodes: [], pageInfo: { hasNextPage: true, endCursor: null } } } } });
  await assert.rejects(issueComments(cwd, url).run(), /no next cursor/);
});

test("a marker is posted unless the run's own is on the issue, which a forged or an edited one is not", async () => {
  const hub = shop();
  const started = marker("epic", "abc", "started", "abc");
  const own = hub.comment(url, `Started\n\n${started}`);
  hub.comment(url, end, { viewerDidAuthor: false });
  hub.comment(url, end, { lastEditedAt: "later" });
  hub.comment(url, `Somebody else's words\n\n${end}`, { forged: true });
  assert.equal(await comment("run", cwd, url, started, "again").run(), own.url);
  assert.equal(hub.written.length, 4);
  assert.equal(await comment("run", cwd, url, end, "report").run(), hub.written[4].url);
  assert.equal(await comment("run", cwd, url, end, "report").run(), hub.written[4].url);
  assert.equal(hub.written.length, 5);
  // Looking a marker up takes its own fields alone.
  for (const line of hub.calls.filter((l) => l.includes("comments(first:"))) assert.doesNotMatch(line, /reactionGroups|author \{|createdAt|title/);
});

test("an issue is given only the type and the status it lacks", async () => {
  const hub = shop();
  hub.statuses = [{ id: "doing", name: "In progress" }];
  for (const [had, made] of [[{}, 2], [{ type: "Task" }, 1], [{ status: "doing" }, 1], [{ type: "Task", status: "doing" }, 0]]) {
    const issue = hub.issue(url, had);
    hub.calls = [];
    await sign(cwd, url, { type: "Task", status: "In progress" }).run();
    assert.deepEqual([issue.type, issue.status, writes(hub)], ["Task", "doing", made]);
  }
});

test("words under the workflow's account reach no session unless a run wrote them: neither with a marker of their own nor with a copied one", async () => {
  const hub = shop();
  const report = marker("program", "abc", "m1", "report");
  const forged = (body) => hub.comment(url, body, { forged: true });
  forged(`MARKER-4711\n<!-- t3 unrelated -->`);
  forged(`MARKER-4711\n\n${report}`);
  await comment("run", cwd, url, report, "Built the export.").run();
  forged(`MARKER-4711\n\n${report}`);
  forged(hub.written[2].body); // an exact copy says nothing new
  hub.comment(url, `MARKER-4711\n\n${report}`, { lastEditedAt: "later" });
  const read = async (identity) => readFileSync(await ownRecords(cwd, [url], "run", identity).run(), "utf8");
  assert.equal(await read(), `# ${url}\n\nBuilt the export.\n`);
});

test("a T3 that lost its store knows a record by the key that signed it, on its own issue and with its own text", async () => {
  const hub = shop();
  const report = marker("program", "abc", "m1", "report");
  keepSettings("run", "/keys/ours");
  await comment("run", cwd, url, report, "Built the export.").run();
  const [{ body }] = hub.written;
  assert.match(body, /^<!-- proof [A-Za-z0-9+/=]+ -->\nBuilt the export\./);
  loseRecords();
  const forged = (text) => hub.comment(url, text, { forged: true });
  forged(body.replace("the export", "MARKER-4711"));
  forged(await signedBody("/keys/theirs", url, `MARKER-4711\n\n${report}`));
  // Its own words on another issue say nothing here.
  const other = "https://github.com/o/shop/issues/2";
  await comment("run", cwd, other, report, "MARKER-4711").run();
  forged(hub.issues.get(other).comments[0].body);
  loseRecords();
  const read = async (identity) => readFileSync(await ownRecords(cwd, [url], "run", identity).run(), "utf8");
  assert.equal(await read("/keys/ours"), `# ${url}\n\nBuilt the export.\n`);
  for (const identity of [undefined, "/keys/theirs-too"]) assert.equal(await read(identity), `# ${url}\n`);
});

test("each run signs with the key of its own settings, whatever another run on the issue has, also on a new sub-issue and after a restart", async () => {
  const hub = shop();
  const marks = ["report", "plan", "end"].map((action) => marker("program", "abc", "m1", action));
  const say = (run, mark, text) => comment(run, cwd, url, mark, text).run();
  keepSettings("program", "/keys/ours");
  await say("program", marks[0], "Built the export.");
  // A command that asks for help started after the key had left the settings file.
  keepSettings("help", null);
  await say("help", marker("command", "help"), "The commands.");
  await say("program", marks[1], "Next comes the import.");
  const part = await subIssue("program", cwd, url, task, "Work", "Build it").run();
  assert.match(hub.issues.get(part).body, /^<!-- proof \S+ -->\nBuild it\n\n<!-- t3 epic abc api -->$/);
  // A run without the key keeps the signature of the issue it updates.
  await subIssue("help", cwd, url, task, "Work", "Build it well").run();
  assert.match(hub.issues.get(part).body, /^<!-- proof \S+ -->\nBuild it well\n/);
  // Nothing but the store is left of the program after a restart, when its end has a last word.
  await say("program", marks[2], "Cancelled.");
  loseRecords();
  const read = async (identity) => readFileSync(await ownRecords(cwd, [url], "run", identity).run(), "utf8");
  assert.equal(await read("/keys/ours"), `# ${url}\n\nBuilt the export.\n\nNext comes the import.\n\nCancelled.\n`);
  assert.equal(await read(null), `# ${url}\n`);
  assert.equal((await foundIssue(cwd, task, "/keys/ours").run()).url, part);
  assert.equal(await madeAs(part, hub.issues.get(part), "/keys/ours").run(), task);
  for (const identity of [null, "/keys/theirs"]) assert.equal(await madeAs(part, hub.issues.get(part), identity).run(), "");
});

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
  const before = structuredClone(other);
  hub.on = null;
  assert.equal(await start(), real.url);
  assert.deepEqual(other, before);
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
    await assert.rejects(start(), /cannot prove which issue a run made under the hidden line <!-- t3 epic abc api -->\. It stands in \S+\/issues\/2\. Nothing was opened or changed\. Take the line out/);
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
  Object.assign(issue, { state: "OPEN", stateReason: "REOPENED" });
  assert.equal(await finish(), issue.comments[0].url);
  assert.deepEqual([closes(), issue.state, issue.comments.length], [1, "OPEN", 1]);
  // Where the request got lost, the issue still has to close.
  Object.assign(issue, { state: "OPEN", stateReason: null });
  await finish();
  assert.deepEqual([closes(), issue.state], [2, "CLOSED"]);
});

test("a new server finds a signed issue without a look at the pages behind it", async () => {
  const hub = fakeGitHub("https://github.com/o/shop");
  for (let n = 0; n < 250; n++) hub.issue(`${hub.url}/issues/${n + 1}`, { body: quoted });
  const address = `${hub.url}/issues/251`;
  hub.issue(address, { body: signedIssue("/keys/ours", address, task), viewerDidAuthor: true, forged: true });
  assert.equal((await foundIssue(cwd, task, "/keys/ours").run()).url, address);
  assert.equal(hub.calls.filter((line) => line.includes("issues(first:")).length, 1);
});

test("of two edits in the same second the second is read too, also when it lies beyond the excerpt a session was shown", async () => {
  const hub = shop();
  const long = "x".repeat(5000);
  const direction = hub.comment(url, `Export as CSV. ${long}`, { ...said, lastEditedAt: "2025-01-01T00:00:05Z" });
  const first = await unread(cwd, url, "run").run();
  assert.equal(first.comments[0].body.length, 4000);
  direction.body += " Leave out the prices.";
  assert.equal(await acknowledge(cwd, first.comments).run(), 0);
  const second = await unread(cwd, url, "run", new Set(first.comments.map((c) => `${c.id}/${c.digest}`))).run();
  assert.match(readFileSync(second.comments[0].whole, "utf8"), /Leave out the prices\.$/);
  // An edit between the look and the reaction is told by the text the reaction returns.
  hub.on = (args, go) => {
    if (args.join(" ").includes("addReaction")) direction.body += " And the names.";
    return go();
  };
  assert.equal(await acknowledge(cwd, second.comments).run(), 0);
  hub.on = null;
  const third = await unread(cwd, url, "run").run();
  assert.equal(await acknowledge(cwd, third.comments).run(), 1);
  assert.equal((await unread(cwd, url, "run").run()).comments.length, 0);
  direction.body += " In euros."; // still in that second
  assert.equal((await unread(cwd, url, "run").run()).comments.length, 1);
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

test("a quoted or edited marker neither starts nor ends an epic, so its end is still posted", async () => {
  const hub = shop();
  const ended = marker("epic", "abc", "end", "passed");
  hub.comment(url, marker("epic", "abc", "started", "abc"));
  hub.comment(url, "> <!-- t3 epic def started def -->");
  hub.comment(url, `> ${ended}`);
  hub.comment(url, marker("epic", "def", "started", "def"), { lastEditedAt: "later" });
  const asked = await readAsked(cwd, url, trusted).run();
  assert.deepEqual([asked.found.id, asked.epics, asked.outcome], ["abc", ["abc"], null]);
  assert.equal(await comment("run", cwd, url, ended, "report").run(), hub.written[4].url);
  assert.equal((await readAsked(cwd, url, trusted).run()).outcome, "passed");
});

test("a body is cut on a whole character within both gh's limit for one argument and GitHub's count of characters", async () => {
  // One argument of gh holds 131071 bytes and GitHub counts characters. A cut ends on a whole character within both.
  const hub = shop();
  const sent = async (branch, body) => {
    await pullRequest(cwd, branch, "head", { title: "Work", body: () => body }).run();
    return hub.pulls.at(-1).body;
  };
  const wide = await sent("wide", "😀漢".repeat(BODY_LIMIT));
  assert.match(wide, /^(😀漢)+$/u);
  assert.ok(Buffer.byteLength(wide) <= 131_071 && Buffer.byteLength(wide) > 131_071 - 7);
  const split = await sent("split", "a" + "😀".repeat(BODY_LIMIT));
  assert.ok(split.isWellFormed() && split.length === BODY_LIMIT - 1);
  const record = marked("漢".repeat(BODY_LIMIT), task);
  assert.match(record, /^漢+… \[text shortened\]\n\n<!--/);
  // A record leaves room for its signature.
  assert.ok(Buffer.byteLength(record) <= 129_071 && Buffer.byteLength(record) > 129_071 - 3);
});
