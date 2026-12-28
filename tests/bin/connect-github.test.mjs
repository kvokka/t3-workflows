// The tool that connects the repositories of the settings (bin/connect-github.mjs), whole, as its user runs it: with a
// home of its own, and `t3`, `gh` and the relay played by the test.
import "../support/environment.mjs";
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { BUN_FLAGS } from "../../workflows/src/engine/tools.mjs";

const TOOL = join(import.meta.dirname, "../../workflows/bin/connect-github.mjs");
const OLD = "https://relay.t3.codes/v1/hooks/old/wf-github-comment.github/old";
const other = { id: 1, config: { url: "https://ci.example" } };
const tunnel = (key) => `{"message":["x",{"tunnelName":"t3-prod-${key}"}]}\n`;

// A home whose settings connect `repositories` (name -> origin of its checkout), whose T3 at `server` has the hook, and
// whose GitHub has the webhooks `hooks`, a page of them per list. The relay answers the first `down` requests as if the
// tunnel were not up. `connect()` runs the tool; `sent` are its writes to GitHub.
// `echoes`: the write to GitHub fails and prints what it was given, in the way of the case it names, to the stream `echoTo`.
// `hooks`: the pages of webhooks, or those for the address. `t3Says`: what T3 prints in place of its hooks.
const setup = async (t, { repositories = { "o/shop": "https://github.com/o/shop.git" }, hooks = [[other]], down = 0, echoes, echoTo = 2, t3Says } = {}) => {
  const home = mkdtempSync(join(tmpdir(), "connect-github-"));
  const requests = [];
  const relay = createServer((request, response) => {
    requests.push(request.url);
    response.writeHead(202).end(requests.length <= down ? "{}" : '{"runId":"r"}');
  });
  await new Promise((resolve) => relay.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    relay.closeAllConnections();
    relay.close();
    rmSync(home, { recursive: true, force: true });
  });
  const relayUrl = `http://127.0.0.1:${relay.address().port}`;
  const file = (...parts) => join(home, ...parts);
  const write = (path, text, mode) => {
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, text, { mode });
  };
  // Another server shares this home. The tunnel of the one in use changed its name since.
  for (const [dir, key] of [[".t3", "b"], ["server", "a"]])
    write(file(dir, "userdata/logs/relay-client.ndjson"), tunnel("0".repeat(16)) + tunnel(key.repeat(16)));
  write(file("bin/t3"), `#!/bin/sh
case "$*" in
  'workflow hooks --json') echo '${t3Says ?? '[{"workflow":"github-comment","path":"/api/hooks/wf-github-comment.github/secret"}]'}';;
  'connect status --json') echo '{"relayUrl":"${relayUrl}/"}';;
  *) exit 1;;
esac\n`, 0o755);
  // GitHub gives the pages of a list as one array only when it is asked to.
  const url = `${relayUrl}/v1/hooks/${"a".repeat(16)}/wf-github-comment.github/secret`;
  write(file("hooks"), JSON.stringify(typeof hooks === "function" ? hooks(url) : hooks));
  write(file("sent"), "");
  write(file("bin/gh"), `#!/bin/sh
case "$*" in
  'api --paginate --slurp repos/'*'/hooks?per_page=100') test -e '${home}/fault' && rm '${home}/fault' && { echo "HTTP 502: Bad Gateway" >&2; exit 1; }
    cat '${home}/hooks';;
  'api --method '*' --input -') test -e '${home}/cut' && { test -s '${home}/cut' && cp '${home}/cut' '${home}/hooks'; echo "connection reset by peer" >&2; exit 1; }
    ${echoes ? `{ ${echoes}; } >&${echoTo}; exit 1` : "true"}; echo "$*" >> '${home}/sent'; cat >> '${home}/sent'; echo >> '${home}/sent';;
  *) echo "unexpected gh $*" >&2; exit 1;;
esac\n`, 0o755);
  for (const [name, origin] of Object.entries(repositories)) {
    execFileSync("git", ["init", "-q", file("code", name)]);
    execFileSync("git", ["-C", file("code", name), "remote", "add", "origin", origin]);
  }
  write(file(".config/t3-workflows/settings.toml"), "[commands.repositories]\n" +
    Object.keys(repositories).map((name) => `"${name}" = "~/code/${name}"\n`).join(""));
  const connect = (...args) => new Promise((resolve) => execFile(process.execPath, [...BUN_FLAGS, TOOL, ...args],
    { cwd: home, env: { HOME: home, T3CODE_HOME: "~/server", GH_TOKEN: "gho_private", PATH: `${file("bin")}:${process.env.PATH}` } },
    (error, stdout, stderr) => {
      assert.doesNotMatch(stdout + stderr, /(?<!\[)secret|gho_/); // whoever has the address may call it, and the token is the person's
      const lines = readFileSync(file("sent"), "utf8").split("\n").filter(Boolean);
      const sent = lines.flatMap((line, i) => i % 2 ? [] : [{ args: line, hook: JSON.parse(lines[i + 1]) }]);
      resolve({ code: error?.code ?? 0, stdout, stderr, sent });
    }));
  // `cut(hooks)`: the next write loses its answer, and GitHub has these webhooks after it, or those of before.
  return { connect, requests, url, fault: () => write(file("fault"), ""), cut: (hooks) => write(file("cut"), hooks ? JSON.stringify(hooks) : "") };
};

test("a repository without the hook gets one at the relay's address, asked for again once the tunnel is up", async (t) => {
  const { connect, requests, url } = await setup(t, { down: 1 });
  const { code, stdout, sent } = await connect();
  assert.equal(code, 0);
  assert.equal(requests.length, 2);
  assert.deepEqual(sent, [{ args: "api --method POST repos/o/shop/hooks --input -",
    hook: { active: true, events: ["issue_comment"], config: { url, content_type: "json" } } }]);
  assert.equal(stdout, "o/shop: connected\n");
});

test("a webhook at the address that was off or got no comments is told as connected again, and one that worked as connected already", async (t) => {
  for (const [more, says] of [[{ active: false }, /connected again, since this webhook was off, got no comments, or sent no JSON\n$/], [{ events: ["push"] }, /connected again/],
    [{ config: { content_type: "form" } }, /connected again/], [{}, /connected already\n$/]]) {
    const { connect } = await setup(t, { hooks: (url) => [[{ id: 2, active: true, events: ["issue_comment"], ...more, config: { url, content_type: "json", ...more.config } }]] });
    const { stdout, sent } = await connect();
    assert.equal(sent[0].args, "api --method PATCH repos/o/shop/hooks/2 --input -");
    assert.match(stdout, says);
  }
});

test("a list of webhooks that GitHub gives at the second try connects the repository", async (t) => {
  const { connect, fault } = await setup(t);
  fault();
  const { code, stdout } = await connect();
  assert.deepEqual([code, stdout], [0, "o/shop: connected\n"]);
});

test("an argument, and a call for help, change nothing", async (t) => {
  const { connect, requests } = await setup(t, { hooks: [[{ id: 33, active: true, events: ["issue_comment"], config: { url: OLD } }]] });
  for (const [arg, code] of [["--help", 0], ["-h", 0], ["--dry-run", 2], ["o/shop", 2]]) {
    const said = await connect(arg);
    assert.deepEqual([said.code, said.sent, requests], [code, [], []], arg);
    assert.match(said.stdout + said.stderr, /It takes no arguments/);
  }
});

test("a webhook that GitHub took without an answer is connected, and one that it never got is not", async (t) => {
  const { connect, cut, url } = await setup(t);
  cut();
  const lost = await connect();
  assert.equal(lost.code, 1);
  assert.match(lost.stderr, /^o\/shop: not connected: connection reset by peer/);
  cut([[other, { id: 2, active: true, events: ["issue_comment"], config: { url, content_type: "form" } }]]);
  assert.equal((await connect()).code, 1); // that one sends no JSON
  cut([[other, { id: 2, active: true, events: ["issue_comment"], config: { url, content_type: "json" } }]]);
  const { code, stdout } = await connect();
  assert.deepEqual([code, stdout.startsWith("o/shop: connected")], [0, true]);
});

test("other webhooks of these workflows that still get each comment are named, and stay", async (t) => {
  const old = (id, more) => ({ id, active: true, events: ["issue_comment"], config: { url: OLD.replace("https://", `https://${id}.`) }, ...more });
  const { connect } = await setup(t, { hooks: [[old(2)], [old(3), old(4, { active: false }), old(5, { events: ["push"] }), old(6, { events: ["*"] })]] });
  const { code, stdout, sent } = await connect();
  assert.deepEqual([code, sent.map(({ args }) => args)], [0, ["api --method PATCH repos/o/shop/hooks/2 --input -"]]);
  assert.match(stdout, /in place of an older address\. GitHub still reports each comment to 2 more of these webhooks\. Delete those you no longer need at https:\/\/github\.com\/o\/shop\/settings\/hooks: 3, 6\n$/);
});

test("the address of a server that is gone is replaced, on whatever page its webhook is, and no other one is touched", async (t) => {
  const { connect, url } = await setup(t, { hooks: [[other], [{ id: 2, config: { url: OLD } }]] });
  const { stdout, sent } = await connect();
  assert.deepEqual(sent.map(({ args, hook }) => [args, hook.config.url]), [["api --method PATCH repos/o/shop/hooks/2 --input -", url]]);
  assert.match(stdout, /in place of an older address/);
});

test("a repository whose checkout is of another one is named and gets no webhook, and the others are connected", async (t) => {
  const { connect } = await setup(t, { repositories: { "o/fork": "git@github.com:someone/fork.git", "O/Shop": "git@github.com:o/shop" } });
  const { code, stdout, stderr, sent } = await connect();
  assert.equal(code, 1);
  assert.match(stderr, /^o\/fork: not connected: .*is a checkout of someone\/fork/);
  assert.equal(stdout, "o/shop: connected\n");
  assert.deepEqual(sent.map(({ args }) => args), ["api --method POST repos/o/shop/hooks --input -"]);
});

test("without a repository in the settings the tool says where to name one, and asks T3 for nothing", async (t) => {
  const { connect, requests } = await setup(t, { repositories: {} });
  const { code, stderr } = await connect();
  assert.equal(code, 1);
  assert.match(stderr, /\[commands\.repositories\].*settings\.toml/);
  assert.deepEqual(requests, []);
});

test("a write that fails and prints what it was given is told by its cause and its repository, without the address, whole or in part", async (t) => {
  for (const hooks of [[[other]], [[{ id: 2, config: { url: OLD } }]]])
    for (const [echoes, echoTo] of [["cat"], ["cat >/dev/null; echo 'HTTP 422: Validation Failed'", 1], ["echo 'HTTP 422: Validation Failed'; cat"], ["echo 'HTTP 422: Validation Failed'; sed 's/.*github.//'"], ["sed 's|/|%2F|g'"], ["echo 'HTTP 422: Validation Failed'; echo \"$GH_TOKEN\""]]) {
      const { connect } = await setup(t, { hooks, echoes, echoTo });
      const { code, stdout, stderr } = await connect(); // which looks for the address in all it prints
      assert.equal(code, 1);
      assert.equal(stdout, "");
      assert.match(stderr, /^o\/shop: not connected: .+/);
      if (echoes.includes("422")) assert.match(stderr, /HTTP 422: Validation Failed/);
    }
});

test("an answer of T3 that is no JSON is named without a word of it", async (t) => {
  const { connect } = await setup(t, { t3Says: "/api/hooks/wf-github-comment.github/secret" });
  const { code, stderr } = await connect();
  assert.deepEqual([code, stderr], [1, "t3 workflow hooks did not answer with JSON\n"]);
});
