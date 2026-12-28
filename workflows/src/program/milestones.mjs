// What the issues of a program's milestones tell of its history, and when that can't count. A run reads them with this (told.mjs), and so does the check
// before a run (preflight.mjs). Without T3's globals, like proven.mjs.
import { validPublished } from "../evidence/pair.mjs";
import { markerLine, milestoneMark, unmarked } from "../github/markers.mjs";
import { MEMBER, PLATFORM } from "../project/platform.mjs";

// The milestones of the program `id` among `parts`, the sub-issues of its issue: each with its number `n`. `made`: the marker that a run made it under. A
// part that only claims to be a milestone is none. Where no other issue has its number, it could be one that this T3 cannot prove, so nothing goes on.
export const milestonesIn = (id, parts) => {
  const numberOf = (text) => {
    const mark = milestoneMark(text, id);
    return mark && !mark.action ? mark.n : null;
  };
  const milestones = [], claims = [];
  for (const { made, ...part } of parts) {
    const n = numberOf(made), claimed = part.viewerDidAuthor && numberOf(part.body);
    if (n) milestones.push({ ...part, n });
    else if (claimed) claims.push({ url: part.url, n: claimed });
  }
  const unproven = claims.find(({ n }) => !milestones.some((m) => m.n === n));
  if (unproven) throw new Error(`${unproven.url} says it is milestone ${unproven.n} of the program ${id}, and this T3 server cannot prove that a run made it. ` +
    "If one did, name the SSH key that signed it as commands.identity in the settings. Otherwise take it out of the sub-issues there.");
  return milestones;
};

export const sequenceOf = (milestones, issue, { started = 0, settled = 0, final } = {}) => {
  const ordered = milestones.toSorted((a, b) => a.n - b.n);
  if ((final && ordered.length !== settled) || Math.max(started, settled) > ordered.length || ordered.some((m, i) => m.n !== i + 1 ||
      (m.state !== "CLOSED" && (i < ordered.length - 1 || m.n <= settled))))
    throw new Error(`Incomplete milestone history on ${issue}`);
  return ordered;
};

// The closing record of a closed milestone among `bodies`, what runs said on its issue. The error has the address that a person has to open again (`reopen`).
export const closureOf = (id, { n, url, stateReason }, bodies) => {
  const body = bodies.findLast((one) => {
    const mark = milestoneMark(one, id);
    return mark?.n === n && mark.action === "closed";
  });
  if (!body && stateReason === "NOT_PLANNED") return { closed: "", heads: [], fell: false, rest: null };
  const invalid = Object.assign(new Error(`Cannot verify the accepted commits of milestone ${n}: ${url}. Check its closing comment or reopen the milestone.`), { reopen: url });
  if (!body) throw invalid;
  let proof;
  try {
    proof = JSON.parse(Buffer.from(milestoneMark(body, id).record, "base64").toString());
  } catch {
    throw invalid;
  }
  const { choice, heads, fell, rest, epic, owed } = proof ?? {};
  const valid = Array.isArray(heads) && typeof fell === "boolean" && (rest === null || typeof rest === "string") &&
    (epic === null || (typeof epic === "string" && /^[0-9a-f]+$/.test(epic))) &&
    (owed === null || (choice === "merge" && (owed?.kept === true || /^[A-Za-z0-9+/]+=*$/.test(owed?.sealed)))) &&
    (choice === "drop" ? stateReason === "NOT_PLANNED" && heads.length === 0 && rest === null :
      choice === "merge" && stateReason === "COMPLETED" && heads.some((r) => r?.repo === PLATFORM) &&
      heads.every((r) => typeof r?.repo === "string" && MEMBER.test(r.repo) &&
        typeof r.head === "string" && /^[0-9a-f]{40}$/.test(r.head) && (r.pair === undefined || validPublished(r.pair))) &&
      new Set(heads.map((r) => r.repo)).size === heads.length);
  if (!valid) throw invalid;
  return { closed: unmarked(body), record: markerLine(body), heads, fell, rest, epic, owed };
};
// How many milestones the program has begun, by what its runs said on its own issue (`bodies`).
export const begunIn = (id, bodies) => Math.max(0, ...bodies.flatMap((body) => {
  const mark = milestoneMark(body, id);
  return ["plan", "report"].includes(mark?.action) ? [mark.n] : [];
}));
