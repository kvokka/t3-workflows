// What makes a before and after pair one that can stand in a record. Without T3's globals, so that a check before a run can read these records too.
const sha = (value) => typeof value === "string" && /^[a-f0-9]{40}$/.test(value);
const MARKS = ",.:!?…()+−–—'-";
const plain = new RegExp(`^[\\p{L}\\p{M}\\p{N} ${MARKS}]+$`, "u");
export const DESCRIPTION = `up to 180 characters: letters, digits, spaces and ${[...MARKS].join(" ")}`;
export const validPair = ({ base, head, description, format }) =>
  sha(base) && sha(head) && base !== head && ["txt", "png"].includes(format) &&
  typeof description === "string" && description.trim() && description.length <= 180 && plain.test(description);
export const validPublished = (pair) => pair && sha(pair.sha) && validPair(pair);
