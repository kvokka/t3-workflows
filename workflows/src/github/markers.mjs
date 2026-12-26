import { MEMBER } from "../project/platform.mjs";

const isMarker = (line) => /^<!-- t3 [^\s<>]+(?: [^\s<>]+)* -->$/.test(line);
// Only the final line belongs to the workflow. Its prose can quote any other record.
export const markerLine = (body) => {
  const text = body.trimEnd();
  const line = text.slice(text.lastIndexOf("\n") + 1);
  return isMarker(line) ? line : "";
};
// Every line that has the form of a marker, for a text whose signature tells which one is the workflow's.
export const markerLines = (body) => body.split(/\r?\n/).filter(isMarker);

// The signature in front of a record (proof.mjs), an HTML comment like the marker.
export const PROOF_LINE = /^<!-- proof ([A-Za-z0-9+/=]+) -->\r?\n/;
export const signatureIn = (body) => PROOF_LINE.exec(body)?.[1];
export const proofsIn = (body) => [...body.matchAll(/^<!-- proof ([A-Za-z0-9+/=]+) -->\r?$/gm)].map(([, signature]) => signature);
// The line above the marker of a comment has a random word for the request. The numbers give the place of what it says among all
// that runs said on the issue (said.mjs): the newest comment before it, and its turn behind that one.
const SAID_LINE = /(?:^|\n)<!-- said [\w-]+ (\d+) (\d+) -->\s*$/;
const above = (body) => body.slice(0, body.trimEnd().lastIndexOf("\n") + 1);
export const withPlace = (text, word, { after, turn }) => {
  const at = text.lastIndexOf("\n") + 1;
  return `${text.slice(0, at)}<!-- said ${word} ${after} ${turn} -->\n${text.slice(at)}`;
};
export const placeIn = (body) => {
  const [line, after, turn] = SAID_LINE.exec(above(body)) ?? [];
  return line ? { after: Number(after), turn: Number(turn) } : undefined;
};
// What a comment of a workflow says to a reader.
export const unmarked = (body) => above(body).replace(SAID_LINE, "").replace(PROOF_LINE, "").trim();

export const markerParts = (body) => markerLine(body).split(" ").slice(2, -1);

export const epicMark = (body) => {
  const [kind, id, type, value, extra] = markerParts(body);
  if (kind !== "epic" || !/^[0-9a-f]+$/.test(id) || extra) return null;
  // A plan comment and an issue for a repository named "plan" have the same marker.
  if (!value && type && MEMBER.test(type)) return { id, repo: type };
  if (type === "end" && ["passed", "failed", "stopped", "cancelled"].includes(value)) return { id, outcome: value };
  if (["started", "input"].includes(type) && value === id) return { id };
  return null;
};

export const epicIssue = (body) => {
  const mark = epicMark(body);
  return mark?.repo ? mark : null;
};

export const milestoneMark = (body, program) => {
  const [kind, id, milestone, action, record, extra] = markerParts(body);
  if (kind !== "program" || id !== program || extra || (action === "closed") !== Boolean(record)) return null;
  const match = /^m([1-9]\d*)(?:\.([1-9]\d*))?$/.exec(milestone);
  if (!match || (!action && match[2])) return null;
  return { n: Number(match[1]), attempt: Number(match[2] ?? 1), action, record };
};
