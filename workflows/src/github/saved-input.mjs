// A run's public detail has no payload. Encrypt owner input and unfinished stand checks for
// the SSH identity of this fnox profile. A new T3 with that identity needs no local state.
import { execFile } from "node:child_process";
import { Payload as Epic, epicOptions } from "../epic/schema.mjs";
import { BODY_LIMIT, comment, marker } from "./github.mjs";
import { markerLine } from "./markers.mjs";
import { Payload as Program } from "../program/keys.mjs";
import { invalidLimits } from "../runs/results.mjs";
import { notify } from "../engine/shell.mjs";
import { step } from "../engine/step.mjs";

const fields = (schema, names) => Object.fromEntries(names.map((name) => [name, schema.fields[name]]));
const options = {
  program: Schema.Struct(fields(Program, ["goal", "autoMerge", "milestones", "base", "architect", "epic", "qa"])),
  epic: Schema.Struct({ ...fields(Epic, ["task", "base", "push"]), ...epicOptions }),
};
const pick = (source, allowed) => Object.fromEntries(Object.keys(allowed)
  .filter((key) => source[key] !== undefined).map((key) => [key, source[key]]));
const ownerInput = (workflow, input) => {
  const chosen = pick(input, options[workflow].fields);
  if (chosen.epic) chosen.epic = pick(chosen.epic, epicOptions);
  return chosen;
};

// Plaintext goes through pipes only. Never put it in arguments, a public error or a GitHub reply.
const pipe = (file, args, input) => Effect.tryPromise({
  try: () => new Promise((resolve, reject) => {
    const child = execFile(file, args, { encoding: "buffer", timeout: 15_000 }, (error, stdout) =>
      error ? reject(error) : resolve(stdout));
    child.stdin.on("error", reject);
    child.stdin.end(input);
  }),
  catch: () => new Error(`${file} failed for the resume input. Check the SSH identity in FNOX_AGE_KEY_FILE.`),
});
const key = () => process.env.FNOX_AGE_KEY_FILE ?? "";
const binding = (workflow, id, run, issue) => `${workflow}/${id}/${run} ${issue}`;

export const sealInput = (workflow, id, run, issue, input) => Effect.gen(function* () {
  const publicKey = yield* pipe("ssh-keygen", ["-y", "-P", "", "-f", key()]);
  const data = JSON.stringify({ for: binding(workflow, id, run, issue), input });
  const sealed = yield* pipe("age", ["-r", publicKey.toString().trim()], data);
  return sealed.toString("base64");
});

export const openInput = (workflow, id, run, issue, saved) => Effect.gen(function* () {
  const data = yield* pipe("age", ["-d", "-i", key()], Buffer.from(saved, "base64"));
  const record = yield* Effect.try({ try: () => JSON.parse(data), catch: () => new Error("Unreadable resume input") });
  if (record?.for !== binding(workflow, id, run, issue))
    return yield* Effect.fail(new Error("Resume input belongs to a different issue or run"));
  return record.input;
});

// Either the command or the program may reach GitHub first, or be the only one
// to reach it. Serialize the marker lookup and creation across the two runs.
export const recordRestart = (root, issue, id, run, guard = (action) => action) =>
  T3.within("program-restart", { limit: 1 }, step("gh-started", { returns: Schema.NullOr(Schema.String) },
    guard(comment(root, issue, marker("program", id, "started", run),
      `▶️ The program \`${id}\` goes on: the run \`${run}\`.`))));

// Even without the binding, age header and authentication tags this input cannot fit.
export const tooLarge = (workflow, input) =>
  4 * Math.ceil(Buffer.byteLength(JSON.stringify(ownerInput(workflow, input))) / 3) > BODY_LIMIT;

export const sizeAdvice = (workflow) =>
  `The encrypted ${workflow} settings exceed the GitHub comment limit. ` +
  (workflow === "program"
    ? 'Commit the goal in the root repository and start from T3 with its path, for example `"goal": "PRD.md"`.'
    : 'Start from T3 with a shorter `task` or a link to the full description that the agents can read.');

export const rejectSize = (workflow, input, issue, run) => Effect.gen(function* () {
  const reason = sizeAdvice(workflow);
  if (issue) yield* step("gh-input-size", { returns: Schema.String },
    comment(input.root, issue, marker("input-size", run), reason));
  yield* notify("notify", input.thread, run, issue ? `${issue} — ${reason}` : reason);
  return yield* T3.stop(reason);
});

export const remember = (workflow, id, run, issue, input) => Effect.gen(function* () {
  const saved = yield* step("gh-input", { returns: Schema.NullOr(Schema.String) }, Effect.gen(function* () {
    if (tooLarge(workflow, input)) return null;
    const sealed = yield* sealInput(workflow, id, run, issue, ownerInput(workflow, input));
    const body = `▶️ The ${workflow} \`${id}\` saved its settings for \`/t3 resume\`.\n\n<!-- input ${sealed} -->`;
    if (body.length > BODY_LIMIT) return null;
    return yield* comment(input.root, issue, marker(workflow, id, "input", run), body);
  }));
  if (saved === null) return yield* rejectSize(workflow, input, issue, run);
});

export const savedInput = (comments, { workflow, id, started = id }) => {
  const mark = marker(workflow, id, "input", started);
  const saved = comments.findLast((c) => c.viewerDidAuthor && markerLine(c.body) === mark);
  if (!saved || saved.lastEditedAt) return null;
  return /<!-- input ([A-Za-z0-9+/=]+) -->\s*$/.exec(saved.body.trimEnd().slice(0, -mark.length))?.[1] ?? null;
};

export const restore = ({ workflow, id, started = id }, issue, saved, changes) =>
  Effect.gen(function* () {
    const settings = ownerInput(workflow, yield* openInput(workflow, id, started, issue, saved));
    if (changes) {
      const allowed = (patch, fields) => patch && typeof patch === "object" && !Array.isArray(patch) &&
        Object.keys(patch).every((name) => Object.hasOwn(fields, name));
      if (!allowed(changes, options[workflow].fields) || ("epic" in changes && !allowed(changes.epic, epicOptions)))
        return yield* Effect.fail(new Error("Only owner settings can change on resume"));
      const epic = changes.epic && { ...settings.epic, ...changes.epic };
      Object.assign(settings, changes, epic ? { epic } : {});
    }
    const validated = yield* Schema.decodeEffect(options[workflow])(settings);
    const invalid = invalidLimits({ ...validated, ...validated.epic });
    if (invalid) return yield* Effect.fail(new Error(invalid));
    return validated;
  });
