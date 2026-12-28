// What the owner started a run with, kept for a run that goes on from it: in T3's store, and sealed on the run's issue
// for a T3 that lost its store. Only the identity of the settings opens a sealed copy.
import { notify } from "../engine/notices.mjs";
import { step, tryPromise } from "../engine/step.mjs";
import { comment } from "./comments.mjs";
import { BODY_LIMIT, marker } from "./gh.mjs";
import { seal, unseal } from "./keys.mjs";
import { markerLine, unmarked } from "./markers.mjs";

const S = Schema;

// The fields of `schema` a value has. Whatever else a run was given is not the owner's to change or to keep. Beside them a
// copy has the people who wrote the task on GitHub: they have to be trusted also when a run goes on.
const pick = (source, { fields }) => Object.fromEntries(Object.keys(fields)
  .filter((key) => source[key] !== undefined).map((key) => [key, source[key]]));

const aboutOf = ({ workflow, id, run, issue }) => `${workflow}/${id}/${run} ${issue}`;
const kept = (origin) => T3.store.entry(`inputs/${aboutOf(origin)}`, S.Json);
const ownIn = (input, schema) => ({ ...pick(input, schema), ...(input.writers && { writers: input.writers }) });
// The same for T3's store as the step `name`, with the handoff that a person wrote for the first of the runs. A command that goes on tells that one apart
// from what the workflows wrote (`given`).
export const keepInput = (name, origin, schema, input) => {
  const given = input.given === undefined ? input.begun : input.given;
  return step(name, { returns: S.Void }, kept(origin).set({ ...ownIn(input, schema), ...(given && { given }) }));
};

// Either the command or the program may reach GitHub first, or be the only one
// to reach it. Serialize the marker lookup and creation across the two runs. `self` is the one that writes.
export const recordRestart = (self, project, issue, id, run, guard = (action) => action) =>
  T3.within("program-restart", { limit: 1 }, step("gh-started", { returns: S.NullOr(S.String) },
    guard(comment(self, project, issue, marker("program", id, "started", run),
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
  if (issue) yield* step("gh-input-size", { returns: S.String }, comment(run, input.project, issue, marker("input-size", run), reason));
  yield* notify("notify", input.thread, run, issue ? `${issue} — ${reason}` : reason);
  return yield* T3.stop(reason);
});

// `origin`: the workflow, its id, run and issue. `schema`: the fields that are the owner's. `ending`: the run ends for what this machine lacks, and the key can
// be a part of that. A later command finds the run by this word of it.
export const remember = (origin, schema, input, settings, ending) => Effect.gen(function* () {
  const { workflow, id, run, issue } = origin;
  const { identity } = settings.commands;
  const own = ownIn(input, schema);
  yield* keepInput("keep-input", origin, schema, input);
  const said = Effect.gen(function* () {
    if (tooLarge(schema, input, settings)) return null;
    const sealed = identity ? `\n\n<!-- input ${yield* tryPromise(() => seal(identity, aboutOf(origin), own))} -->` : "";
    const body = `▶️ The ${workflow} \`${id}\` keeps its settings for \`/t3 resume\`.${sealed}`;
    if (body.length > BODY_LIMIT) return null;
    return yield* comment(run, input.project, issue, marker(workflow, id, "input", run), body);
  });
  if (ending) return yield* step.try("gh-input", { returns: S.NullOr(S.String) }, said);
  const saved = yield* step("gh-input", { returns: S.NullOr(S.String) }, said);
  if (saved === null) return yield* rejectSize(workflow, input, issue, run);
});

// `bodies`: the comments of the issue that a run wrote.
export const sealedInput = (bodies, { workflow, id, started = id }) => {
  const mark = marker(workflow, id, "input", started);
  const saved = bodies.findLast((body) => markerLine(body) === mark);
  return saved ? /<!-- input ([A-Za-z0-9+/=]+) -->$/.exec(unmarked(saved))?.[1] ?? null : null;
};

// The input to go on with, with the owner's `changes`; null when neither T3 nor the issue has it. A new task in the
// changes is a text of `by`. An earlier version kept that the task came from the issue, and nobody's name: no `writers` in the list then.
export const restore = ({ workflow, id, started = id }, issue, sealed, { schema, changes, by, check }, { commands: { identity } }) =>
  Effect.gen(function* () {
    const origin = { workflow, id, run: started, issue };
    const own = Option.getOrNull(yield* kept(origin).get) ?? (sealed ? yield* tryPromise(() => unseal(identity, aboutOf(origin), sealed)) : null);
    if (own === null) return null;
    const unknown = Object.keys(changes ?? {}).filter((key) => !Object.hasOwn(schema.fields, key));
    if (unknown.length) return yield* Effect.fail(new Error(`Only the owner's settings can change on resume, not ${unknown.join(", ")}`));
    const blank = ["task", "goal"].find((key) => typeof changes?.[key] === "string" && !changes[key].trim());
    if (blank) return yield* Effect.fail(new Error(`The new ${blank} has no text`));
    const validated = yield* S.decodeEffect(schema)({ ...pick(own, schema), ...changes });
    const invalid = check(validated);
    if (invalid) return yield* Effect.fail(new Error(invalid));
    const writers = ["task", "goal"].some((key) => Object.hasOwn(changes ?? {}, key)) ? [by] : own.writers ?? (own.fromIssue && []);
    return { ...validated, ...(writers && { writers }), ...(own.given && { given: own.given }) };
  });
