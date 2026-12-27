// TOML that a person wrote. An error has the line and the key of the fault, and leaves out the value, which can be private.
import { parse } from "smol-toml";

const PART = String.raw`(?:[\w-]+|"[^"]*"|'[^']*')`;
const KEY = new RegExp(String.raw`^\s*(${PART}(?:\s*\.\s*${PART})*)\s*[=:]`), TABLE = /^\s*\[+\s*([^\]]*?)\s*(?:\]|$)/;
const BARE = new RegExp(String.raw`^\s*(${PART}(?:\s*\.\s*${PART})*)\s+["'\w[{-]`);
const parses = (source) => {
  try {
    return !!parse(source);
  } catch {
    return false;
  }
};
export const parseToml = (source, what) => {
  try {
    return parse(source);
  } catch (cause) {
    const lines = source.split("\n").slice(0, cause.line), before = lines.slice(0, -1);
    const top = lines.findLastIndex((line) => TABLE.test(line));
    // A value can go on over more lines than that of its key. A key can also lack the sign behind it.
    const name = parses(before.join("\n")) ? (KEY.exec(lines.at(-1)) ?? BARE.exec(lines.at(-1)))?.[1] : KEY.exec(before.slice(top + 1).findLast((line) => KEY.test(line)) ?? "")?.[1];
    const key = [TABLE.exec(lines[top] ?? "")?.[1], name].filter(Boolean).join(".");
    throw new Error(`${what} does not parse as TOML at line ${cause.line}${key && `, ${key}`}: ${cause.message.split("\n")[0].replace("Invalid TOML document: ", "")}`, { cause });
  }
};
