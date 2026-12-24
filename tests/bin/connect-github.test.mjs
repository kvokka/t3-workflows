// The script that connects the repositories (lib/connect-hooks.mjs), whole, with `t3`, `gh` and the relay played by the
// test: `node lib/connect-hooks.test.mjs`.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { after, test } from "node:test";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const home = mkdtempSync(join(tmpdir(), "connect-hooks-"));
const file = (name) => join(home, name);
const calls = [];
// The tunnel is not up yet at the first request.
const relay = createServer((request, response) => {
  calls.push(request.url);
  response.writeHead(202).end(calls.length === 1 ? "{}" : '{"runId":"r"}');
});
await new Promise((resolve) => relay.listen(0, "127.0.0.1", resolve));
const origin = `http://127.0.0.1:${relay.address().port}`;
after(() => {
  relay.close();
  rmSync(home, { recursive: true, force: true });
});
const script = (name, body) => writeFileSync(file(`bin/${name}`), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
mkdirSync(file("bin"));
const tunnel = (key) => `{"message":["x",{"tunnelName":"t3-prod-${key}"}]}\n`;
for (const [dir, key] of [[".t3", "b"], ["server", "a"]]) {
  mkdirSync(file(`${dir}/userdata/logs`), { recursive: true });
  writeFileSync(file(`${dir}/userdata/logs/relay-client.ndjson`), tunnel("0".repeat(16)) + tunnel(key.repeat(16)));
}
script("t3", `case "$1" in workflow) echo '[{"workflow":"github-comment","path":"/api/hooks/wf-github-comment.github/secret"}]';; *) echo '{"relayUrl":"${origin}/"}';; esac`);
script("gh", `case "$*" in *--method*) echo "$*" >> ${home}/calls; cat >> ${home}/calls;; *) cat ${home}/hooks;; esac`);
// The script has a repository of the test in place of those connected.
writeFileSync(file("roots.mjs"), `import { ROOTS } from ${JSON.stringify(new URL("../../workflows/src/settings/connected.mjs", import.meta.url).href)};\nROOTS.clear();\nROOTS.set("o/shop", "/none");\n`);

const connect = async (hooks) => {
  writeFileSync(file("calls"), "");
  writeFileSync(file("hooks"), JSON.stringify(hooks));
  const env = { ...process.env, HOME: home, T3CODE_HOME: "~/server", PATH: `${file("bin")}:${process.env.PATH}` };
  const { stdout } = await promisify(execFile)(process.execPath,
    ["--import", file("roots.mjs"), join(import.meta.dirname, "../../workflows/bin/connect-github.mjs")], { cwd: home, env });
  assert.doesNotMatch(stdout, /secret/);
  const [args, hook] = readFileSync(file("calls"), "utf8").trim().split("\n");
  return { stdout, args, hook: JSON.parse(hook) };
};
const other = { id: 1, config: { url: "https://ci.example" } };
const url = `${origin}/v1/hooks/${"a".repeat(16)}/wf-github-comment.github/secret`;

test("a repository without the hook gets one at the relay's address, asked for again once the tunnel is up", async () => {
  const made = await connect([other]);
  assert.equal(calls.length, 2);
  assert.match(made.args, /--method POST repos\/o\/shop\/hooks --input -/);
  assert.deepEqual(made.hook, { active: true, events: ["issue_comment"], config: { url, content_type: "json" } });
});

test("the address of a server that is gone is replaced, and no other webhook is touched", async () => {
  const moved = await connect([other, { id: 2, config: { url: "https://relay.t3.codes/v1/hooks/old/wf-github-comment.github/old" } }]);
  assert.match(moved.args, /--method PATCH repos\/o\/shop\/hooks\/2 /);
  assert.equal(moved.hook.config.url, url);
  assert.match(moved.stdout, /in place of an older address/);
});
