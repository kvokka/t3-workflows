// What T3's store knows of the comments a run wrote, for a test that seeds the comments of an earlier run.
import { mkdirSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { records, signatureBy } from "./runtime.mjs";
import { plainKey } from "../../workflows/src/engine/keys.mjs";

const { markerLine, withPlace } = await import("../../workflows/src/github/markers.mjs");
const { digestOf, recordsKey } = await import("../../workflows/src/github/proven.mjs");
const { commentIn, withRequest } = await import("../../workflows/src/github/said.mjs");
const { settingsFrom } = await import("../../workflows/src/settings/file.mjs");

const noted = (issue, change) => records.set(recordsKey(issue), { ...records.get(recordsKey(issue)), ...change });
// The entry of the store for the comment `url` with the text `body`: what it says, and the request that brought it.
export const requestOf = (body, url) => [digestOf(markerLine(body) || body), { after: commentIn(url) - 1, turn: 0 }, { digest: digestOf(body.trimEnd()), after: commentIn(url) - 1, url }];
// The runs on this T3 wrote the comment `url` with the text `body` on `issue`, or made the issue itself under the marker `mark`.
export const vouch = (issue, body, url) => {
  const { said = [] } = records.get(recordsKey(issue)) ?? {};
  const number = commentIn(url);
  if (said.some(({ sent }) => sent.some((request) => commentIn(request.url) === number))) return;
  noted(issue, { said: withRequest(said, ...requestOf(body, url)) });
};
export const vouchIssue = (issue, mark) => noted(issue, { mark });
// A comment of a run without the hidden line that every request has of its own.
export const plain = (body) => body.replace(/\n<!-- said [^>]+ -->(?=\n)/, "");
// `body` as a run writes it on `issue` behind the comment number `after` when the settings name the key `identity`. Any T3 with
// that key knows it.
export const signedBody = (identity, issue, body, after = 0) => {
  const text = withPlace(plain(body.trimEnd()), "word", { after, turn: 0 });
  return `<!-- proof ${signatureBy(identity, `${issue}\n${text}`)} -->\n${text}`;
};
// The body of an issue that a run made under its last line, the marker.
export const signedIssue = (identity, issue, body) => `<!-- proof ${signatureBy(identity, `made ${issue}\n${body.trimEnd().split("\n").at(-1)}`)} -->\n${body}`;
// The run `run` has the settings `settings`, as it keeps them from its start to its end. It began at `since`.
export const keep = (run, settings, since = Date.now()) => records.set(`run-settings/${run}`, { settings, since });
// The same with the default settings and the key `identity`, null for none.
export const keepSettings = (run, identity = null, since) => {
  const { commands, ...settings } = settingsFrom("", "settings.toml");
  keep(run, { ...settings, commands: { ...commands, identity } }, since);
};
// The run `by` started the one with this workflow and key. Without that word the key is what somebody gave a run of theirs.
export const startedBy = (by, { workflow, key }) => records.set(`started-by/${workflow}/${key}`, by);
// The reservation of the child that a run started for `key`, undefined without one.
export const childOf = (workflow, key) => [...records].find(([at]) => at.startsWith("children/") && plainKey(at) === `children/${workflow}/${key}`)?.[1];
// Until the test `t` ends, `ssh-keygen` finds no key at any path.
export const loseKey = (t, dir) => {
  const { PATH } = process.env;
  t.after(() => { process.env.PATH = PATH; });
  const bin = join(dir, "no-key");
  mkdirSync(bin, { recursive: true });
  for (const [name, script] of [["ssh-keygen", "echo 'No such file or directory' >&2\nexit 1"], ["ssh", "echo OpenSSH_9.8p7 >&2"]])
    writeFileSync(join(bin, name), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  process.env.PATH = `${bin}${delimiter}${PATH}`;
};
// A new T3 knows nothing of the comments.
export const loseRecords = () => { for (const key of [...records.keys()]) if (key.startsWith("records/")) records.delete(key); };
// For a test that plays more than one run under the same id: what the one before saw after its sessions.
export const forgetLooks = () => { for (const key of [...records.keys()]) if (/^(?:left|scripts)\//.test(key)) records.delete(key); };
// The key under which the store has the last word on the work of `branch` in a checkout.
export const wordKey = (worktree, branch = "main") => `checkouts/${encodeURIComponent(branch)}${worktree}`;
// The server stops at each write to the store of which `stops(key, value)` says so, for the test `t`.
export const stopWrites = (t, stops) => {
  const { entry } = T3.store;
  return t.mock.method(T3.store, "entry", (key, schema) => {
    const stored = entry(key, schema);
    const kept = (value) => { if (stops(key, value)) throw new Error("stopped"); return value; };
    return { ...stored, set: (value) => Effect.sync(() => stored.set(kept(value)).run()), update: (change) => stored.update((prior) => kept(change(prior))) };
  });
};
