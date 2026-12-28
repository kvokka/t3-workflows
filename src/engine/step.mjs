// `T3.step` and `T3.step.try` for every workflow, with a result a person can read on the run's page. T3 prints a string
// as it is and anything nested as one line of JSON. So a result that is no text is stored as indented text after YAML,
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

// The result of a step in the journal of another run, whole.
export const resultIn = (returns, { result }) => stored(returns).read(result);

// Only reads opt in. T3 retries the effect (including defects) before settling an attempt.
export const READ_RETRY = { times: 1 };

// A failure here pauses the run. The advice of an error says what a person can do before they resume it.
export const withAdvice = (message, advice, more) => Object.assign(new Error(message), { advice, ...more });
const advised = (cause) => cause?.advice ? Object.assign(new Error(`${cause.message}. ${cause.advice}, then resume the run`), { cause }) : cause;
export const step = (name, { returns, retry }, body) => {
  const { write, read } = stored(returns);
  return Effect.flatMap(T3.step(name, { returns: Schema.Json, retry }, Effect.flatMap(Effect.mapError(body, advised), write)), read);
};
// An error that waits for a person: it says what they have to do before the body runs again. That takes a paused run.
export const forPerson = (cause) => Object.assign(cause, { forPerson: true });
// `asks`: the body can meet such an error, or one with advice, which then pauses the run as in `step`. A function names those that do. Every other failure is
// returned.
step.try = (name, { returns, retry, asks }, body) => {
  if (asks) {
    // T3 sees no failure in one that the step returns, so the attempts of `retry` are made here.
    const once = Effect.catchDefect(Effect.map(body, (value) => ({ outcome: "done", value })), Effect.fail);
    const waits = typeof asks === "function" ? asks : (cause) => cause?.forPerson || cause?.advice;
    const tried = (more) => Effect.catch(once, (cause) => waits(cause) ? Effect.fail(cause) : more > 0 ? tried(more - 1)
      : Effect.succeed({ outcome: "failed", reason: cause?.message ?? String(cause) }));
    return step(name, { returns: Schema.Struct({ outcome: Schema.Literals(["done", "failed"]), reason: Schema.optional(Schema.String), value: Schema.optional(returns) }) },
      tried(retry?.times ?? 0));
  }
  const { write, read } = stored(returns);
  const tried = T3.step.try(name, { returns: Schema.Json, retry }, Effect.flatMap(body, write));
  return Effect.flatMap(tried, (ended) =>
    ended.outcome === "failed" ? Effect.succeed(ended) : Effect.map(read(ended.value), (value) => ({ outcome: "done", value })),
  );
};

// An async call as an effect that fails with what the call threw.
export const tryPromise = (call) => Effect.tryPromise({ try: call, catch: (cause) => cause });
