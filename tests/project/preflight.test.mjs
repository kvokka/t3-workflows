// The look at a program before a run goes on with it: it finds the commits and the repositories the run itself would
// (`resumeOf`), and moves nothing while it looks.
import assert from "node:assert/strict";
import { renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { fakeGitHub } from "../support/github.mjs";
import { loseRecords, signedBody, signedIssue, vouchIssue } from "../support/records.mjs";
import { GATE, mapOf, sandbox } from "../support/repos.mjs";
import { commands, git, records, refused } from "../support/runtime.mjs";

const { comment } = await import("../../workflows/src/github/comments.mjs");
const { foundIssue, ownIssue } = await import("../../workflows/src/github/issues.mjs");
const { MARK, markOf } = await import("../../workflows/src/git/holders.mjs");
const { closureMark } = await import("../../workflows/src/github/record.mjs");
const { basePair } = await import("../../workflows/src/program/bases.mjs");
const { programIssue } = await import("../../workflows/src/program/issue.mjs");
const { goesOnFrom } = await import("../../workflows/src/program/preflight.mjs");
const { resumeOf } = await import("../../workflows/src/program/resume.mjs");
const { settingsFrom } = await import("../../workflows/src/settings/file.mjs");

const branch = "program/p";
const issue = "https://github.com/o/shop/issues/1";
T3.runs = () => Effect.succeed([]);
beforeEach(() => records.clear());
afterEach(() => { commands.on = null; });
const head = (path, ref = "HEAD") => git(path, "rev-parse", ref);
const commit = (path, message) => (git(path, "commit", "-qm", message, "--allow-empty"), head(path));

const recordOf = (name, sha, path) => `Starting commits\n\n<!-- t3 program p bases ${basePair(name, { head: sha, path })} -->`;
// The platform `o/shop` with its member `o/api`. The program's issue is on GitHub, and the command line of T3 lists what
// the store holds. `record(name, head, path, fields)` writes the starting commit of a repository, by
// default as a run does.
const product = (t) => {
  const { dir, repo, cleanup } = sandbox("preflight");
  t.after(cleanup);
  const shop = repo("shop", { files: { "t3.json": GATE, "engineering/platform.toml": mapOf("api") }, origin: true });
  const api = repo("api", { files: { "t3.json": GATE }, origin: true });
  const hub = fakeGitHub("https://github.com/o/shop");
  hub.issue(issue);
  hub.on = (args, go) => {
    const line = args.join(" ");
    assert.doesNotMatch(line, /mutation|^issue (?:create|comment|edit|close)/);
    return args.includes("--slurp") ? [go()] : go();
  };
  // A run asks for an address on GitHub before it opens an issue. Behind this one is the folder.
  writeFileSync(join(dir, "ssh"), `#!/bin/sh\nexec sh -c "$(echo "$2" | sed "s#'/#'${dir}/#")"\n`, { mode: 0o755 });
  for (const [key, value] of Object.entries({ "core.sshCommand": join(dir, "ssh"), "ssh.variant": "simple", "remote.origin.url": "ssh://git@github.com/o/shop.git" })) git(shop, "config", key, value);
  const runs = []; // the program's, each `{ runId, status, input }`
  commands.on = (file, args) => {
    if (file !== "t3") return;
    const line = args.join(" ");
    if (line.startsWith("workflow store list ") && args[4] === "--json") return [...records].filter(([key]) => key.startsWith(args[3])).map(([key, value]) => ({ key, value }));
    if (line.startsWith("workflow list --status ")) return runs.filter((run) => run.status === args[3] && args[5] === "program-p").map((run) => ({ workflow: "program", retired: false, ...run }));
    if (line.startsWith("workflow show ")) return { run: runs.find((run) => run.runId === args[2]), steps: [] };
  };
  const refs = () => [shop, api].map((path) => git(path, "show-ref"));
  return {
    dir, shop, api, hub, refs, runs,
    record: (name, sha, path, fields) => hub.comment(issue, recordOf(name, sha, path), fields),
    // What the look finds, having moved no ref and written no record.
    look: async (options) => {
      const before = [refs(), structuredClone([...records])];
      const found = await goesOnFrom(shop, "p", options);
      assert.deepEqual([refs(), [...records]], before);
      return { ...found, heads: Object.fromEntries(Object.entries(found.projects).map(([name, { base }]) => [name, base])) };
    },
    resume: (base, options) => resumeOf("p", branch, shop, base, issue, [], "run", options).run(),
  };
};

test("a program goes on from the newer branch on origin and from the recorded start of a member, while the checkouts stand elsewhere", async (t) => {
  const { api, dir, look, record, resume, shop } = product(t);
  const started = { platform: head(shop), api: head(api) };
  record("platform", started.platform, ".");
  record("api", started.api, "../api");
  git(shop, "branch", branch);
  git(shop, "push", "-q", "origin", branch);
  const author = join(dir, "author");
  git(dir, "clone", "-qb", branch, `${shop}.git`, author);
  const newest = commit(author, "milestone 1");
  git(author, "push", "-q", "origin", branch);
  commit(api, "unrelated work");
  const { heads, projects, records: recorded } = await look({ issue });
  assert.deepEqual(heads, { platform: newest, api: started.api });
  assert.deepEqual([projects.platform.local, projects.platform.tip, projects.api.local, projects.api.tip], [started.platform, newest, null, null]);
  assert.deepEqual(Object.keys(recorded), ["platform", "api"]);
  assert.deepEqual((await resume()).heads, heads);
});

test("a program that stopped before its first record starts at the commit it pinned, and a new member where the run is told to", async (t) => {
  const { api, look, resume, shop } = product(t);
  const start = head(shop);
  records.set(`${branch}/name`, { start, headline: "Shop", file: "PRD.md" });
  commit(shop, "later");
  git(api, "branch", "stable");
  const later = commit(api, "later");
  for (const [base, member] of [[undefined, later], ["stable", head(api, "stable")]]) {
    const { heads, records: recorded } = await look({ issue, base });
    assert.deepEqual([heads, recorded], [{ platform: start, api: member }, Object.create(null)]);
    assert.deepEqual((await resume(base, { start })).heads, heads);
  }
});

test("the issue of a program is the one given, the one T3 keeps for it, or the one that carries its marker", async (t) => {
  const { hub, look } = product(t);
  const mark = (id) => `A program\n\n<!-- t3 program ${id} -->`;
  hub.issue("https://github.com/o/shop/issues/2", { body: mark("p"), viewerDidAuthor: false });
  hub.issue("https://github.com/o/shop/issues/3", { body: `> ${mark("p").split("\n").at(-1)}\n\nand more`, viewerDidAuthor: true });
  hub.issue("https://github.com/o/shop/issues/4", { body: mark("q"), viewerDidAuthor: true });
  // None is the program's own, so a run would open one.
  assert.equal((await look()).issue, null);
  const own = "https://github.com/o/shop/issues/5";
  hub.issue(own, { body: mark("p"), viewerDidAuthor: true });
  // A newer copy of the marker takes nothing over.
  hub.issue("https://github.com/o/shop/issues/6", { body: mark("p"), viewerDidAuthor: true, forged: true });
  assert.equal((await look()).issue, own);
  // Also after people rewrote its text. A T3 that lost its store finds it by the signature.
  hub.issues.get(own).body = "Rewritten";
  assert.equal((await look()).issue, own);
  hub.issues.get(own).body = signedIssue("/keys/ours", own, mark("p"));
  loseRecords();
  hub.comment(issue, "Another run's word");
  assert.equal((await look({ identity: "/keys/ours" })).issue, own);
  records.set(`${branch}/issue`, { url: issue });
  assert.equal((await look()).issue, issue);
  await assert.rejects(look({ issue: own }), /Program p reports to \S+issues\/1 and cannot switch its history to \S+issues\/5/);
  records.delete(`${branch}/issue`);
  await assert.rejects(look({ issue: "https://github.com/o/api/issues/1" }), /is no issue of o\/shop, the origin of/);
});

test("the look takes and refuses an issue as the run does, with the same words, whatever T3 keeps for the program", async (t) => {
  const { hub, look, shop } = product(t);
  const { on } = hub;
  T3.stop = (reason) => Effect.fail(new Error(reason));
  t.after(() => { T3.stop = undefined; });
  const at = (n, repo = "shop") => `https://github.com/o/${repo}/issues/${n}`;
  // GitHub knows the first one by several addresses, and the seventh and eighth are a moved issue and a pull request. A run
  // opened the second one, and the third is a copy of it.
  const known = [`${at(1)}#issue-2345678`, at(1).replace("https://", "http://www."), at(1, "Shop")];
  hub.on = (args, go) => {
    const from = args.find((arg) => arg.startsWith("url="))?.slice(4);
    const elsewhere = { [at(7)]: null, [at(8)]: { ...hub.issues.get(at(1)), url: at(8).replace("issues", "pull") } };
    return on(args, known.includes(from) ? () => ({ data: { resource: hub.issues.get(at(1)) } }) : from in elsewhere ? () => ({ data: { resource: elsewhere[from] } }) : go);
  };
  hub.issue(at(9, "api"));
  hub.issue(at(2), { body: "Goal\n\n<!-- t3 program p -->", viewerDidAuthor: true });
  hub.issue(at(3), { body: "Goal\n\n<!-- t3 program p -->", viewerDidAuthor: true, forged: true });
  const kept = [undefined, {}, { url: at(1) }, { url: at(2) }, { url: at(7) }, { url: at(8) }, { url: at(9, "api") }];
  const cases = kept.flatMap((home) => [undefined, at(1), ...known, at(2), at(3), at(7), at(8), at(9, "api"), `${at(1)}/x`].map((issue) => [home, issue]));
  // The last two have no origin on GitHub.
  for (const [i, [home, issue]] of [...cases, [undefined, undefined], [{}, undefined]].entries()) {
    if (i === cases.length) git(shop, "remote", "set-url", "origin", `${shop}.git`);
    const own = structuredClone([...records]);
    const set = () => {
      records.clear();
      for (const [key, value] of own) records.set(key, value);
      if (home) records.set(`${branch}/issue`, home);
    };
    set();
    const looked = await look({ issue }).then(({ issue }) => issue, ({ message }) => message);
    const ran = await programIssue({ project: shop, goal: "Sell", program: "p", issue }, "p", "Shop", "run", settingsFrom("", "settings.toml")).run()
      .then(({ url }) => url, ({ message }) => message);
    assert.equal(looked, ran, JSON.stringify([home, issue]));
    records.clear();
    for (const [key, value] of own) records.set(key, value);
  }
});

test("the look and the run find a program's issue by the same rule: by the first text after a creation without a reply, and with a claim alone or a text that is gone both refuse", async (t) => {
  const { hub, look, shop } = product(t);
  const { on } = hub;
  const mark = "<!-- t3 program p -->";
  const both = async (options) => {
    const [looked, ran] = await Promise.allSettled([look(options), foundIssue(shop, mark, null).run()]);
    assert.equal(looked.reason?.message, ran.reason?.message);
    if (ran.status === "fulfilled") assert.equal(looked.value.issue, ran.value.url);
    return looked;
  };
  const claim = hub.issue("https://github.com/o/shop/issues/2", { body: `Mine\n\n${mark}`, viewerDidAuthor: true, forged: true });
  assert.match((await both()).reason.message, /cannot prove which issue a run made .* It stands in \S+\/issues\/2\. Nothing was opened/);
  claim.body = "Mine";
  hub.on = (args, go) => args[1] === "create" ? (go(), refused("reply lost")) : go();
  await assert.rejects(ownIssue("run", shop, mark, "Shop", "A program").run(), /reply lost/);
  hub.on = on;
  const own = "https://github.com/o/shop/issues/3";
  assert.equal((await both()).value.issue, own);
  // Also beside an older issue that got the marker since, beside a copy, and once people rewrote it.
  hub.rewrite(claim.url, `${mark}\n\nMine`);
  hub.issue("https://github.com/o/shop/issues/4", { body: hub.issues.get(own).body, viewerDidAuthor: true, forged: true });
  hub.rewrite(own, "Updated by the owner");
  assert.equal((await both()).value.issue, own);
  hub.issues.get(own).created = null;
  assert.match((await both()).reason.message, /cannot tell whether a run made \S+\/issues\/3 under .*t3 workflow store delete/);
  // Once somebody deleted it, its copy may not take its place. A pull request with that number would say that there was none.
  const kept = hub.issues.get(own);
  hub.remove(own);
  assert.match((await both()).reason.message, /cannot tell whether a run made \S+\/issues\/4 .* or somebody copied it, since GitHub shows nothing at the earlier number 3,/);
  hub.pulls.push({ url: "https://github.com/o/shop/pull/3" });
  assert.equal((await both()).value.issue, "https://github.com/o/shop/issues/4");
  hub.pulls.pop();
  hub.issue(own, kept);
  // One that a run made under another marker is out of the question.
  vouchIssue(own, "<!-- t3 program q -->");
  assert.equal((await both()).value.issue, "https://github.com/o/shop/issues/4");
});

test("the look and the run find the issue that replaced a deleted one also once a person took its marker out", async (t) => {
  const { hub, look, shop } = product(t);
  const { on } = hub;
  const mark = "<!-- t3 program p -->";
  const open = () => ownIssue("run", shop, mark, "Shop", "A program").run();
  const gone = new Set();
  hub.on = (args, go) => gone.has(args.find((arg) => arg.startsWith("url="))?.slice(4)) ? { data: { resource: null } } : go();
  const first = (await open()).url;
  gone.add(first);
  hub.remove(first);
  const { url } = await open();
  hub.rewrite(url, "Mine");
  hub.on = (args, go) => on(args, () => gone.has(args.find((arg) => arg.startsWith("url="))?.slice(4)) ? { data: { resource: null } } : go());
  assert.deepEqual([(await look()).issue, (await foundIssue(shop, mark, null).run()).url], [url, url]);
  assert.notEqual(url, first);
});

test("a program whose branch another checkout has is refused before a run, as by the run, and its own worktree is no such checkout", async (t) => {
  const { api, dir, look, record, resume, shop } = product(t);
  record("platform", head(shop), ".");
  record("api", head(api), "../api");
  for (const path of [shop, api]) git(path, "branch", branch);
  for (const path of [shop, api]) git(path, "push", "-q", `${path}.git`, branch);
  git(shop, "switch", "-q", branch);
  await assert.rejects(look({ issue }), /o\/shop has program\/p, and the run works on that in \S+\/shop\/program-p\. Switch that checkout to another branch/);
  git(shop, "switch", "-q", "main");
  const own = join(dir, ".t3/worktrees/shop/program-p");
  git(shop, "worktree", "add", "-q", own, branch);
  await assert.rejects(look({ issue }), /program-p was not created by program\/p\. Put that worktree back, or save your work/);
  writeFileSync(join(git(own, "rev-parse", "--absolute-git-dir"), MARK), markOf(own, branch));
  assert.equal((await look({ issue })).issue, issue);
  assert.ok(await resume());
});

test("a program that an earlier run holds, or whose worktree has work of a person, is refused before a run", async (t) => {
  const { api, dir, look, record, resume, runs, shop } = product(t);
  record("platform", head(shop), ".");
  record("api", head(api), "../api");
  const own = join(dir, ".t3/worktrees/shop/program-p");
  git(shop, "worktree", "add", "-qb", branch, own);
  git(own, "commit", "-q", "--allow-empty", "-m", "docs: plan");
  writeFileSync(join(git(own, "rev-parse", "--absolute-git-dir"), MARK), markOf(own, branch));
  git(shop, "push", "-q", `${shop}.git`, branch);
  const good = async () => assert.equal((await look({ issue })).issue, issue);
  await good();
  for (const status of ["running", "waiting", "paused"]) {
    runs.push({ runId: "earlier", status, input: { issue } });
    await assert.rejects(look({ issue }), new RegExp(`The program p is still under way: the run earlier is ${status}${status === "paused" ? "\\. Resume it with t3 workflow resume earlier" : "$"}`));
    runs[0].input.issue = "https://github.com/O/Shop/issues/1#issuecomment-2"; // the same issue
    await assert.rejects(look({ issue }), /The program p is still under way/);
    // One of another issue only has its id, and T3 goes on with none whose version is gone.
    runs[0].input.issue = `${issue}0`;
    await good();
    runs.splice(0, 1, { runId: "earlier", status, retired: true, input: { issue } });
    await good();
    runs.pop();
  }
  writeFileSync(join(own, "draft"), "mine");
  await assert.rejects(look({ issue }), /Expected a clean program\/p in \S+program-p, found 1 uncommitted paths\. Move your work away/);
  git(own, "switch", "-qc", "milestone/p-m1"); // the next run takes that work into a stash
  await good();
  git(own, "switch", "-qc", "personal");
  await assert.rejects(look({ issue }), /Unexpected branch personal in \S+program-p\. Switch back to program\/p/);
  rmSync(join(own, "draft"));
  git(own, "switch", "-q", branch);
  assert.throws(() => git(own, "-c", "user.name=t", "-c", "user.email=t@example.org", "rebase", "-q", "--exec", "false", "HEAD~1", "--force-rebase"));
  await assert.rejects(look({ issue }), /Nobody has ended the rebase of program\/p in \S+program-p\. Finish the rebase of program\/p there/);
  git(own, "rebase", "--abort");
  renameSync(own, `${own}-away`);
  await assert.rejects(look({ issue }), /Missing worktree \S+program-p\. Put it back there\. If it is gone for good, run git -C/);
  renameSync(`${own}-away`, own);
  await good();
  assert.ok(await resume());
});

test("a history that a run would refuse is refused here with the same words", async (t) => {
  const { api, hub, look, record, resume, shop } = product(t);
  const refused = async (message, options) => {
    await assert.rejects(resume(undefined, options), message);
    await assert.rejects(look({ issue, ...options }), message);
  };
  await refused(/A program|The goal needs a file of its own/, { goal: "ROADMAP.md" });
  git(shop, "branch", branch);
  await refused(/Missing starting commit for existing program\/p in .*shop/);
  record("platform", head(shop), ".");
  record("api", head(api), "../elsewhere/api");
  await refused(/Restore the place of api in engineering\/platform\.toml/);
  hub.comment(issue, "<!-- t3 program p bases platform=wrong -->");
  await refused(/Invalid or conflicting starting records for program\/p/);
});

test("the look and the run refuse the same milestones on the issue, and pass one that was dropped", async (t) => {
  const { api, hub, look, record, resume, shop } = product(t);
  for (const path of [shop, api]) {
    git(path, "branch", branch);
    git(path, "push", "-q", `${path}.git`, branch);
  }
  record("platform", head(shop), ".");
  record("api", head(api), "../api");
  const part = (n, fields) => hub.issue(`${hub.url}/issues/${n + 1}`, { parent: issue, viewerDidAuthor: true, title: `Milestone ${n}`, body: `Task\n\n<!-- t3 program p m${n} -->`, ...fields }).url;
  const merged = (heads) => `Done\n\n${closureMark("p", "m1", "merge", false, heads.map(([repo, sha]) => ({ repo, head: sha })), null, null)}`;
  for (const [seed, message] of [
    [() => [part(2)], /Incomplete milestone history on \S+issues\/1$/],
    [() => [part(1, { state: "CLOSED", stateReason: "COMPLETED" })], /Cannot verify the accepted commits of milestone 1: \S+issues\/2/],
    [() => {
      const url = part(1, { state: "CLOSED", stateReason: "COMPLETED" });
      hub.comment(url, merged([["platform", head(shop)], ["api", commit(api, "unmerged")]]));
      return [url];
    }, /^Error: api: \w{40} must be reachable on both program\/p and origin\/program\/p$/],
  ]) {
    const parts = seed();
    await assert.rejects(resume(), message);
    await assert.rejects(look({ issue }), message);
    for (const url of parts) hub.issues.delete(url);
  }
  part(1, { state: "CLOSED", stateReason: "NOT_PLANNED" });
  assert.deepEqual([(await look({ issue })).issue, (await resume()).milestone], [issue, 2]);
});

test("the look and the run count the same records, whatever else the account wrote: by the store, by the key without it, and with neither both refuse", async (t) => {
  const { api, hub, look, record, refs, resume, shop } = product(t);
  const KEY = "/keys/ours";
  const started = { platform: head(shop), api: head(api) };
  const later = commit(shop, "later");
  const signed = await signedBody(KEY, issue, recordOf("platform", started.platform, "."));
  hub.comment(issue, signed);
  record("api", started.api, "../api"); // by a run whose settings named no key
  // Another commit under the same account: before the run's own and after it, with a copied signature and with none.
  for (const body of [recordOf("platform", later, "."), signed.replace(started.platform, later), await signedBody("/keys/theirs", issue, recordOf("platform", later, "."))])
    hub.comment(issue, body, { forged: true });
  hub.issues.get(issue).comments.unshift(hub.issues.get(issue).comments.splice(2, 1)[0]);
  const both = async (identity) => {
    const before = refs();
    const [looked] = await Promise.allSettled([look({ issue, identity })]);
    const [ran] = await Promise.allSettled([resume(undefined, { identity })]);
    assert.deepEqual(refs(), before);
    assert.equal(looked.reason?.message, ran.reason?.message);
    if (looked.status === "fulfilled") assert.deepEqual(looked.value.heads, ran.value.heads);
    return looked;
  };
  for (const identity of [KEY, null]) assert.deepEqual((await both(identity)).value.heads, started);
  loseRecords();
  for (const identity of [null, "/keys/theirs-too"]) assert.match((await both(identity)).reason.message, /This T3 server wrote no record of program\/p on .* Name the SSH key that signed them/);
  const known = (await both(KEY)).value;
  assert.deepEqual([known.heads.platform, Object.keys(known.records)], [started.platform, ["platform"]]);
});

test("the look and the run count the records that a run wrote with an earlier account of the server", async (t) => {
  const { api, hub, look, resume, shop } = product(t);
  const started = { platform: head(shop), api: head(api) };
  const { on } = hub;
  hub.on = null;
  for (const [name, sha, path] of [["platform", started.platform, "."], ["api", started.api, "../api"]])
    await comment("run", shop, issue, recordOf(name, sha, path).split("\n").at(-1), "Starting commits").run();
  hub.on = on;
  for (const path of [shop, api]) commit(path, "later");
  hub.signIn("new");
  const { heads, records: recorded } = await look({ issue });
  assert.deepEqual([heads, Object.keys(recorded)], [started, ["platform", "api"]]);
  assert.deepEqual((await resume()).heads, heads);
});

test("words of others and edited records count for nothing", async (t) => {
  const { hub, look, record, shop } = product(t);
  record("platform", head(shop), ".");
  for (const fields of [{ viewerDidAuthor: false }, { lastEditedAt: "2025-01-02T00:00:00Z" }]) hub.comment(issue, "<!-- t3 program p bases platform=wrong -->", fields);
  assert.deepEqual(Object.keys((await look({ issue })).records), ["platform"]);
});
