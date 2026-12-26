// What T3's store knows of the comments a run wrote, for a test that seeds the comments of an earlier run.
import { mkdirSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { records, signatureBy } from "./runtime.mjs";
import { plainKey } from "../../workflows/src/engine/keys.mjs";

const { digestOf, recordsKey } = await import("../../workflows/src/github/proven.mjs");
const { settingsFrom } = await import("../../workflows/src/settings/file.mjs");

const noted = (issue, change) => records.set(recordsKey(issue), { ...records.get(recordsKey(issue)), ...change });
// The runs on this T3 wrote the comment `url` with the text `body` on `issue`, or made the issue itself under the marker
// `mark`. Without `url` an older version did.
export const vouch = (issue, body, url) => {
  const { said = [], digests = [] } = records.get(recordsKey(issue)) ?? {};
  const digest = digestOf(body.trimEnd());
  noted(issue, url ? { said: [...said, { digest, url }] } : { digests: [...digests, digest] });
};
export const vouchIssue = (issue, mark) => noted(issue, { mark });
// `body` as a run writes it on `issue` when the settings name the key `identity`. Any T3 with that key knows it.
export const signedBody = (identity, issue, body) => `<!-- proof ${signatureBy(identity, `${issue}\n${body.trimEnd()}`)} -->\n${body}`;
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
