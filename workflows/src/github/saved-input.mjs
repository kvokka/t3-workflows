// What the owner started a run with, kept for a run that goes on from it: in T3's store, and sealed on the run's issue
// for a T3 that lost its store. Only the identity of the settings opens a sealed copy.
import { execFile } from "node:child_process";
import { notify } from "../engine/notices.mjs";
import { step } from "../engine/step.mjs";
import { comment } from "./comments.mjs";
import { BODY_LIMIT, marker } from "./gh.mjs";
import { markerLine } from "./markers.mjs";

const S = Schema;

// The fields of `schema` a value has. Whatever else a run was given is not the owner's to change or to keep.
const pick = (source, { fields }) => Object.fromEntries(Object.keys(fields)
  .filter((key) => source[key] !== undefined).map((key) => [key, source[key]]));

// Plaintext goes through pipes only. Never put it in arguments, a public error or a GitHub reply.
const pipe = (file, args, input) => Effect.tryPromise({
  try: () => new Promise((resolve, reject) => {
    const child = execFile(file, args, { encoding: "buffer", timeout: 15_000 }, (error, stdout) =>
      error ? reject(error) : resolve(stdout));
    child.stdin.on("error", reject);
    child.stdin.end(input);
  }),
  catch: () => new Error(`${file} failed for sealed input. Check the SSH key commands.identity names in the settings, and that age is installed.`),
});
// `about` binds a sealed value to what it was sealed for, so that it opens nowhere else.
export const seal = (identity, about, value) => Effect.gen(function* () {
  const publicKey = yield* pipe("ssh-keygen", ["-y", "-P", "", "-f", identity]);
  const sealed = yield* pipe("age", ["-r", publicKey.toString().trim()], JSON.stringify({ for: about, value }));
  return sealed.toString("base64");
});
export const unseal = (identity, about, sealed) => Effect.gen(function* () {
  if (!identity) return yield* Effect.fail(new Error("Sealed input needs commands.identity in the settings"));
  const data = yield* pipe("age", ["-d", "-i", identity], Buffer.from(sealed, "base64"));
  const record = yield* Effect.try({ try: () => JSON.parse(data), catch: () => new Error("Unreadable sealed input") });
  if (record?.for !== about) return yield* Effect.fail(new Error("Sealed input belongs to a different issue or run"));
  return record.value;
});

const aboutOf = ({ workflow, id, run, issue }) => `${workflow}/${id}/${run} ${issue}`;
const kept = (origin) => T3.store.entry(`inputs/${aboutOf(origin)}`, S.Json);

// Either the command or the program may reach GitHub first, or be the only one
// to reach it. Serialize the marker lookup and creation across the two runs.
export const recordRestart = (project, issue, id, run, guard = (action) => action) =>
  T3.within("program-restart", { limit: 1 }, step("gh-started", { returns: S.NullOr(S.String) },
    guard(comment(project, issue, marker("program", id, "started", run),
      `▶️ The program \`${id}\` goes on: the run \`${run}\`.`))));

// Even without the binding, age header and authentication tags this input cannot fit into a comment.
export const tooLarge = (schema, input, { commands: { identity } }) => !!identity &&
  4 * Math.ceil(Buffer.byteLength(JSON.stringify(pick(input, schema))) / 3) > BODY_LIMIT;
export const sizeAdvice = (workflow) =>
  `The sealed settings of the ${workflow} exceed the GitHub comment limit. ` +
  (workflow === "program"
    ? 'Commit the goal in the repository and start from T3 with its path, for example `"goal": "PRD.md"`.'
    : 'Start from T3 with a shorter `task` or a link to the full description that the agents can read.');
export const rejectSize = (workflow, input, issue, run) => Effect.gen(function* () {
  const reason = sizeAdvice(workflow);
  if (issue) yield* step("gh-input-size", { returns: S.String }, comment(input.project, issue, marker("input-size", run), reason));
  yield* notify("notify", input.thread, run, issue ? `${issue} — ${reason}` : reason);
  return yield* T3.stop(reason);
});

// `origin`: the workflow, its id, run and issue. `schema`: the fields that are the owner's.
export const remember = (origin, schema, input, settings) => Effect.gen(function* () {
  const { workflow, id, run, issue } = origin;
  const { identity } = settings.commands;
  const own = pick(input, schema);
  yield* step("keep-input", { returns: S.Void }, kept(origin).set(own));
  const saved = yield* step("gh-input", { returns: S.NullOr(S.String) }, Effect.gen(function* () {
    if (tooLarge(schema, input, settings)) return null;
    const sealed = identity ? `\n\n<!-- input ${yield* seal(identity, aboutOf(origin), own)} -->` : "";
    const body = `▶️ The ${workflow} \`${id}\` keeps its settings for \`/t3 resume\`.${sealed}`;
    if (body.length > BODY_LIMIT) return null;
    return yield* comment(input.project, issue, marker(workflow, id, "input", run), body);
  }));
  if (saved === null) return yield* rejectSize(workflow, input, issue, run);
});

export const sealedInput = (comments, { workflow, id, started = id }) => {
  const mark = marker(workflow, id, "input", started);
  const saved = comments.findLast((c) => c.viewerDidAuthor && markerLine(c.body) === mark);
  if (!saved || saved.lastEditedAt) return null;
  return /<!-- input ([A-Za-z0-9+/=]+) -->\s*$/.exec(saved.body.trimEnd().slice(0, -mark.length))?.[1] ?? null;
};

// The input to go on with, with the owner's `changes`; null when neither T3 nor the issue has it.
export const restore = ({ workflow, id, started = id }, issue, sealed, { schema, changes, check }, { commands: { identity } }) =>
  Effect.gen(function* () {
    const origin = { workflow, id, run: started, issue };
    const own = Option.getOrNull(yield* kept(origin).get) ?? (sealed ? yield* unseal(identity, aboutOf(origin), sealed) : null);
    if (own === null) return null;
    const unknown = Object.keys(changes ?? {}).filter((key) => !Object.hasOwn(schema.fields, key));
    if (unknown.length) return yield* Effect.fail(new Error(`Only the owner's settings can change on resume, not ${unknown.join(", ")}`));
    const validated = yield* S.decodeEffect(schema)({ ...pick(own, schema), ...changes });
    const invalid = check(validated);
    if (invalid) return yield* Effect.fail(new Error(invalid));
    return validated;
  });
