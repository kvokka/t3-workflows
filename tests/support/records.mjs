// What T3's store knows of the comments a run wrote, for a test that seeds the comments of an earlier run.
import { records, signatureBy } from "./runtime.mjs";

const { digestOf } = await import("../../workflows/src/github/proof.mjs");

// The runs on this T3 wrote `body` on `issue`.
export const vouch = (issue, body) => {
  const key = `records/${encodeURIComponent(issue)}`;
  const held = records.get(key) ?? { identity: null, digests: [] };
  records.set(key, { ...held, digests: [...held.digests, digestOf(body.trimEnd())] });
};
// `body` as a run writes it on `issue` when the settings name the key `identity`. Any T3 with that key knows it.
export const signedBody = (identity, issue, body) => `<!-- proof ${signatureBy(identity, `${issue}\n${body.trimEnd()}`)} -->\n${body}`;
// A new T3 knows nothing of the comments.
export const loseRecords = () => { for (const key of [...records.keys()]) if (key.startsWith("records/")) records.delete(key); };
