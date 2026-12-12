// `T3.step` and `T3.step.try` for every workflow, with a result a person can read on the run's page: T3 prints a string
// as it is and anything nested as one line of JSON, so a result that is no text is stored as indented text after YAML,
// and read back from it on a replay. The step's row shows how it begins.

// The text: a key and its value, `- ` before an item, `|` before a text of several lines, two spaces for each level.
const KEY = /^([\w./][\w./-]*|"(?:[^"\\]|\\.)*"):(?: ([^]*))?$/;
const NAME = /^[\w./][\w./-]*$/; // a key that needs no quotes
const isJson = (text) => {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
};
const filled = (value) => typeof value === "object" && value !== null && Object.keys(value).length > 0;
const under = (lines) => lines.map((line) => `  ${line}`);
// `keyed`: the value stands after its key, where a string that looks like a key or an item is taken for neither.
const lined = (value, keyed = false) => {
  if (typeof value === "string") {
    if (value.includes("\n")) return ["|", ...value.split("\n")];
    const other = value !== value.trim() || value === "" || value === "|" || isJson(value) || (!keyed && (KEY.test(value) || value.startsWith("- ")));
    return [other ? JSON.stringify(value) : value];
  }
  if (!filled(value)) return [JSON.stringify(value)];
  if (Array.isArray(value))
    return value.flatMap((item) => {
      const [first, ...rest] = lined(item);
      return [`- ${first}`, ...under(rest)];
    });
  return Object.entries(value).flatMap(([key, field]) => {
    const name = NAME.test(key) ? key : JSON.stringify(key);
    const lines = lined(field, true);
    return filled(field) ? [`${name}:`, ...under(lines)] : [`${name}: ${lines[0]}`, ...under(lines.slice(1))];
  });
};
const scalar = (first, rest) => (first === "|" ? rest.join("\n") : isJson(first) ? JSON.parse(first) : first);
const unlined = (lines) => {
  const [first, ...rest] = lines;
  const isList = first.startsWith("- ");
  if (first === "|" || (!isList && !KEY.test(first))) return scalar(first, rest);
  const parts = []; // an item or a key each, with the lines under it
  for (const line of lines) line.startsWith("  ") ? parts.at(-1).push(line.slice(2)) : parts.push([line]);
  if (isList) return parts.map(([line, ...own]) => unlined([line.slice(2), ...own]));
  return Object.fromEntries(
    parts.map(([line, ...own]) => {
      const [, key, value] = KEY.exec(line);
      return [key.startsWith('"') ? JSON.parse(key) : key, value === undefined ? unlined(own) : scalar(value, own)];
    }),
  );
};
export const toText = (json) => lined(json).join("\n");
export const fromText = (text) => unlined(text.split("\n"));

// A result that is a text stays as it is; null stays null, which T3 shows as nothing.
const isString = ({ _tag, types }) => _tag === "String" || (_tag === "Union" && types.some(isString));
const stored = (returns) => {
  const codec = Schema.toCodecJson(returns);
  const text = !isString(returns.ast);
  return {
    write: (value) => Effect.map(Schema.encodeEffect(codec)(value), (json = null) => (text && json !== null ? toText(json) : json)),
    read: (json) => Effect.orDie(Schema.decodeEffect(codec)(text && typeof json === "string" ? fromText(json) : json)),
  };
};

export const step = (name, { returns }, body) => {
  const { write, read } = stored(returns);
  return Effect.flatMap(T3.step(name, { returns: Schema.Json }, Effect.flatMap(body, write)), read);
};
const reasonOf = (error) => (error?.message ?? String(error)) + (error?.cause === undefined ? "" : `: ${reasonOf(error.cause)}`);
// As `T3.step.try`, whose row says "outcome: done" of every step: here it says the value, or why there is none.
step.try = (name, { returns }, body) => {
  const { write, read } = stored(returns);
  const failed = (error) => Effect.succeed({ failed: reasonOf(error) });
  const tried = Effect.catchDefect(Effect.catch(Effect.map(Effect.flatMap(body, write), (value) => ({ value })), failed), failed);
  return Effect.flatMap(T3.step(name, { returns: Schema.Json }, tried), (ended) =>
    "failed" in ended ? Effect.succeed({ outcome: "failed", reason: ended.failed }) : Effect.map(read(ended.value), (value) => ({ outcome: "done", value })),
  );
};
