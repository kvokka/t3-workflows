// What `gh` gets of the server's credentials, and what shows of them in the results and errors of the calls.
import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { commands, records, refused } from "../support/runtime.mjs";
import { cwd, finished, shop, url } from "../support/texts.mjs";

const { comment, markRead } = await import("../../workflows/src/github/comments.mjs");
const { gh, ghResult, marker, signedIn } = await import("../../workflows/src/github/gh.mjs");
const { sign } = await import("../../workflows/src/github/issues.mjs");
const TOKEN = "gho_synthetic+token/1";
const SERVER = { GITHUB_TOKEN: "ghp_synthetic_of_the_server", NPM_TOKEN: "npm_synthetic", GH_HOST: "github.com" };
beforeEach(() => {
  records.clear();
  Object.assign(process.env, SERVER);
});
afterEach(() => { for (const name of Object.keys(SERVER)) delete process.env[name]; });
const clean = (value) => assert.doesNotMatch(typeof value === "string" ? value : JSON.stringify(value), /synthetic/);
// `gh` prints the token it got on both streams, beside the cause.
const loud = (env) => refused(`error with ${env.GH_TOKEN ?? env.GITHUB_TOKEN}, ${encodeURIComponent(env.GH_TOKEN ?? "")}: rate limit`, `out ${env.GH_TOKEN ?? env.GITHUB_TOKEN}`);
const failing = async (running) => {
  const { message } = await running.then(assert.fail, (cause) => cause);
  clean(message);
  assert.match(message, /rate limit/);
};

test("an error of gh has its cause and no token, whichever call of a write fails", async () => {
  const say = () => comment("run", cwd, url, marker("epic", "abc", "started", "abc"), "Started").run();
  for (const which of ["issue comment", "api graphql"]) {
    const hub = shop();
    commands.token = () => TOKEN;
    hub.on = (args, go, { env }) => args.slice(0, 2).join(" ") === which ? loud(env) : go();
    await failing(say());
  }
  const { hub, back } = await finished();
  commands.token = () => TOKEN;
  hub.on = (args, go, { env }) => args.slice(0, 2).join(" ") === "pr edit" ? loud(env) : go();
  await failing(back());
  clean([...records]);
});

test("the token of the server's environment is out of results and errors too, and gh gets no other credential", async () => {
  const hub = shop();
  const given = [];
  hub.on = (args, go, { env }) => (given.push(env), loud(env));
  for (const { code, out, stdout } of [await ghResult(cwd, ["issue", "view", url]).run(), await ghResult({ cwd, token: TOKEN }, ["issue", "view", url]).run()]) {
    assert.equal(code, 1);
    assert.match(out, /out \[secret\]error with \[secret\]/);
    assert.equal(stdout, "out [secret]");
  }
  await failing(gh(cwd, "issue", "view", url).run());
  await failing(sign(cwd, url, { type: "Task" }).run());
  assert.deepEqual([given[0].GITHUB_TOKEN, given[0].GH_TOKEN], [SERVER.GITHUB_TOKEN, undefined]);
  // The one of the account at that moment takes the place of all.
  assert.deepEqual([given[1].GITHUB_TOKEN, given[1].GH_TOKEN, given[1].GH_ENTERPRISE_TOKEN], [undefined, TOKEN, TOKEN]);
  for (const env of given) assert.deepEqual([env.NPM_TOKEN, env.GH_HOST, env.PATH], [undefined, "github.com", process.env.PATH]);
  // A call that worked gives no token either.
  hub.on = (args, go, { env }) => ({ data: { r0: { reaction: { content: "EYES" }, subject: { id: "1", body: env.GITHUB_TOKEN } } } });
  clean((await ghResult(cwd, ["api", "graphql"]).run()).stdout);
  assert.equal(await markRead(cwd, [{ id: "1", digest: "other" }]).run(), 0);
});

test("a lookup of the token that fails or gives no token says why, and nothing that it printed on the way", async () => {
  shop();
  for (const [answer, why] of [
    [refused(`cannot store ${TOKEN}: the keyring is locked`, TOKEN), /^gh auth token: cannot store \[secret\]: the keyring is locked$/],
    [refused("", TOKEN), /^gh auth token: it exited with 1$/],
    [refused("", `rate limit for ${SERVER.GITHUB_TOKEN}`), /^gh auth token: rate limit for \[secret\]$/],
    [refused("no oauth token found for github.com"), /^gh auth token: no oauth token found for github\.com$/],
    [`A new release of gh is there\n${TOKEN}`, /^gh auth token: it gave more than one word, and a token is one$/],
    ["", /^gh auth token: it gave none$/],
  ]) {
    commands.token = () => answer;
    const { message } = await signedIn(cwd).run().then(assert.fail, (cause) => cause);
    clean(message);
    assert.match(message, why);
  }
});

test("a variable for a token with a value of one character damages no answer", async (t) => {
  const hub = shop();
  process.env.GH_ENTERPRISE_TOKEN = "1";
  t.after(() => { delete process.env.GH_ENTERPRISE_TOKEN; });
  hub.on = () => ({number:1});
  const { json } = await import("../../workflows/src/github/gh.mjs");
  assert.deepEqual(await json(cwd,"issue","view",url).run(), {number:1});
});

test("a cause that gh prints on both streams stays readable", async () => {
  shop();
  commands.token = () => refused("the keyring is locked", "the keyring is locked");
  await assert.rejects(signedIn(cwd).run(), /keyring is locked/);
});

test("a number in the variable for a token damages no answer, and a cause on standard output alone stays readable", async (t) => {
  const hub = shop();
  process.env.GH_ENTERPRISE_TOKEN = "123456";
  t.after(() => { delete process.env.GH_ENTERPRISE_TOKEN; });
  hub.on = () => ({ number: 1234567 });
  const { json } = await import("../../workflows/src/github/gh.mjs");
  assert.deepEqual(await json(cwd, "issue", "view", url).run(), { number: 1234567 });
  commands.token = () => refused("", `${TOKEN}\nthe keyring is locked by ${TOKEN}`);
  await assert.rejects(signedIn(cwd).run(), /^Error: gh auth token: the keyring is locked by \[secret\]$/);
});

// GitHub fails `times` times for the calls that `which` begins, `lost` after it has done them.
const faulty = (hub, which, times, { why = "HTTP 502: Bad Gateway (https://api.github.com/graphql)", lost } = {}) => {
  const made = { calls: 0 };
  hub.on = (args, go) => {
    if (!args.join(" ").startsWith(which) || ++made.calls > times) return go();
    if (lost) go();
    return refused(why);
  };
  return made;
};
test("a look at GitHub outlasts a fault of a moment, and one that stays is told with the number of attempts", async () => {
  const hub = shop();
  const { json } = await import("../../workflows/src/github/gh.mjs");
  const look = () => json(cwd, "issue", "view", url, "--json", "id").run();
  for (const why of [undefined, "error connecting to api.github.com", "read tcp: connection reset by peer", 'Post "https://api.github.com/graphql": net/http: TLS handshake timeout']) {
    faulty(hub, "issue view", 2, { why });
    assert.equal((await look()).id, hub.issues.get(url).id);
  }
  const down = faulty(hub, "issue view", 9);
  await assert.rejects(look(), /^Error: gh issue view: HTTP 502: Bad Gateway \(https:\S+\) \(after 3 attempts\)$/);
  assert.equal(down.calls, 3);
  for (const why of ["HTTP 404: Not Found", "GraphQL: Could not resolve to a node with the global id of '1'"]) {
    const gone = faulty(hub, "issue view", 9, { why });
    await assert.rejects(look(), /^(?!.*attempts)/);
    assert.equal(gone.calls, 1, why);
  }
});

test("a write goes out once more after such a fault, and only where GitHub shows none that arrived", async () => {
  const write = () => comment("run", cwd, url, marker("epic", "abc", "started", "abc"), "Started").run();
  for (const [lost, calls] of [[false, 2], [true, 1]]) {
    records.clear();
    const hub = shop();
    const made = faulty(hub, "issue comment", 1, { lost });
    assert.equal(await write(), hub.written[0].url);
    assert.deepEqual([hub.written.length, made.calls], [1, calls]);
  }
  records.clear();
  const hub = shop();
  const made = faulty(hub, "issue comment", 9);
  await assert.rejects(write(), /^Error: gh issue comment: HTTP 502/);
  assert.equal(made.calls, 2);
  // Neither a mutation nor a command that writes counts as a look.
  for (const args of [["api", "graphql", "-f", "query=mutation($id: ID!) { x }"], ["issue", "close", url], ["api", "repos/o/shop/issues/1", "-X", "PATCH"]]) {
    const once = faulty(hub, args.slice(0, 2).join(" "), 9);
    assert.equal((await ghResult(cwd, args).run()).code, 1);
    assert.equal(once.calls, 1);
  }
});
