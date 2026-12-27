// TOML that a person wrote. An error has the line and the key of the fault, and leaves out the value, which can be private.
import { parse } from "smol-toml";

const PART = String.raw`(?:[\w-]+|"[^"]*"|'[^']*')`;
const KEY = new RegExp(String.raw`^\s*(${PART}(?:\s*\.\s*${PART})*)\s*[=:]`), TABLE = /^\s*\[+\s*([^\]]*?)\s*(?:\]|$)/;
export const parseToml = (source, what) => {
  try {
    return parse(source);
  } catch (cause) {
    const lines = source.split("\n").slice(0, cause.line);
    // A value can go on over more lines than that of its key.
    const top = lines.findLastIndex((line) => TABLE.test(line)), at = lines.slice(top + 1).findLast((line) => KEY.test(line));
    const key = [TABLE.exec(lines[top] ?? "")?.[1], KEY.exec(at ?? "")?.[1]].filter(Boolean).join(".");
    throw new Error(`${what} does not parse as TOML at line ${cause.line}${key && `, ${key}`}: ${cause.message.split("\n")[0].replace("Invalid TOML document: ", "")}`, { cause });
  }
};
