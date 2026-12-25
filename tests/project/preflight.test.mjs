// The look at a program before a run goes on with it: it finds the commits and the repositories the run itself would
// (`resumeOf`), and moves nothing while it looks.
import assert from "node:assert/strict";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { fakeGitHub } from "../support/github.mjs";
import { GATE, mapOf, sandbox } from "../support/repos.mjs";
import { commands, git, records } from "../support/runtime.mjs";

const { basePair } = await import("../../workflows/src/program/bases.mjs");
const { goesOnFrom } = await import("../../workflows/src/program/preflight.mjs");
const { resumeOf } = await import("../../workflows/src/program/resume.mjs");

const branch = "program/p";
const issue = "https://github.com/o/shop/issues/1";
T3.runs = () => Effect.succeed([]);
beforeEach(() => records.clear());
afterEach(() => { commands.on = null; });
const head = (path, ref = "HEAD") => git(path, "rev-parse", ref);
const commit = (path, message) => (git(path, "commit", "-qm", message, "--allow-empty"), head(path));

// The platform `o/shop` with its member `o/api`. The program's issue is on GitHub, and the command line of T3 lists what
// the store holds. `record(name, head, path)` writes the starting commit of a repository as a run does.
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
  commands.on = (file, args) => file === "t3" && args.join(" ") === `workflow store list ${branch}/ --json`
    ? [...records].filter(([key]) => key.startsWith(`${branch}/`)).map(([key, value]) => ({ key, value })) : undefined;
  const refs = () => [shop, api].map((path) => git(path, "show-ref"));
  return {
    dir, shop, api, hub, refs,
    record: (name, sha, path) => hub.comment(issue, `Starting commits\n\n<!-- t3 program p bases ${basePair(name, { head: sha, path })} -->`),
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
  hub.issue("https://github.com/o/shop/issues/3", { body: `${mark("p")}\nand more`, viewerDidAuthor: true });
  hub.issue("https://github.com/o/shop/issues/4", { body: mark("q"), viewerDidAuthor: true });
  await assert.rejects(look(), /no issue in o\/shop names the program p as its own\. Give the address of its issue with --issue/);
  const own = "https://github.com/o/shop/issues/5";
  hub.issue(own, { body: mark("p"), viewerDidAuthor: true });
  assert.equal((await look()).issue, own);
  records.set(`${branch}/issue`, { url: issue });
  assert.equal((await look()).issue, issue);
  await assert.rejects(look({ issue: own }), /the program p reports to \S+issues\/1\. A run can't switch its history to \S+issues\/5/);
  await assert.rejects(look({ issue: "https://github.com/o/api/issues/1" }), /is no issue of o\/shop, the origin of/);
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

test("words of others and edited records count for nothing", async (t) => {
  const { hub, look, record, shop } = product(t);
  record("platform", head(shop), ".");
  for (const fields of [{ viewerDidAuthor: false }, { lastEditedAt: "2025-01-02T00:00:00Z" }]) hub.comment(issue, "<!-- t3 program p bases platform=wrong -->", fields);
  assert.deepEqual(Object.keys((await look({ issue })).records), ["platform"]);
});
