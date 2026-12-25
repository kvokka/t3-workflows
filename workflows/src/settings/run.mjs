// The settings of a run: read once and kept in its journal, so that a later edit reaches new runs only. The runs it waits
// for take the same ones.
import { openAt } from "../engine/links.mjs";
import { READ_RETRY, step, tryPromise } from "../engine/step.mjs";
import { chooseRoles, loadSettings } from "./file.mjs";
import { checkInstances } from "./instances.mjs";
import { CLIENTS, presetOf, roleErrors, ROLES } from "./roles.mjs";

const S = Schema;

const Role = S.Struct({ client: S.String, model: S.String, effort: S.String });
const Settings = S.Struct({
  language: S.String,
  url: S.NullOr(S.String),
  instances: S.Record(S.String, S.String),
  roles: S.Record(S.String, Role),
  commands: S.Struct({ identity: S.NullOr(S.String), repositories: S.Record(S.String, S.String) }),
});
// What a run's input can say of a role, for that run and those it starts. A struct would drop a key it does not know
// without a word, and the run would go on with another model than the one asked for.
const only = (names, value) => S.Record(S.String, value).check(S.makeFilter((given) => {
  const unknown = Object.keys(given).filter((key) => !names.includes(key));
  return !unknown.length || `unknown key ${unknown.join(", ")}. The keys are ${names.join(", ")}`;
}));
export const Choice = only(["client", "model", "effort"], S.String);
export const Choices = only(Object.keys(ROLES), Choice);

// The settings `own` with what a run's input chooses. `uses` names the roles the run can start sessions for. It throws
// what cannot work with its key: a choice that is no role's, and what no session of these roles can start with.
export const chosenIn = async (own, { roles: choices, planReviewers, seamReview }, uses) => {
  const { roles, errors } = chooseRoles(own.roles, choices);
  const reviewers = (planReviewers ?? []).map((choice) => ({ ...roles.plan_reviewer, ...choice }));
  errors.push(...reviewers.flatMap((role, i) => roleErrors(`planReviewers[${i}]`, role)));
  if (errors.length) throw new Error(`The run's input: ${errors.join("; ")}.`);
  // The input can name other reviewers of the plan in place of the role, and leave out the review of the seams.
  const used = uses.filter((name) => !(name === "plan_reviewer" && planReviewers) && !(name === "seam_reviewer" && seamReview === false));
  await checkInstances(own.instances, Object.fromEntries(used.map((name) => [name, roles[name]])), reviewers);
  return { ...own, roles };
};

// The settings a run hands to the runs it starts, by its id. Only the reservation of a child proves whose they are, so an
// input never carries them.
const handed = (run) => T3.store.entry(`run-settings/${run}`, Settings);
export const handOn = (run, settings) => step("settings-kept", { returns: S.Void }, handed(run.id).set(settings));
// Its children have ended before, each with these settings in its own journal.
export const forgetSettings = (run) => handed(run).delete;
const handedBy = (parent) => Effect.flatMap(handed(parent).get, (kept) => Option.isSome(kept) ? Effect.succeed(kept.value)
  : Effect.fail(new Error(`The run ${parent} that started this one left no settings for it. Start the work again with a new run in its place`)));

// The first step of a run that starts by itself. Settings that cannot be used end it before any session. A run with a
// parent proves its reservation first (`awaitHandoff`) and takes the settings of that parent, which has checked them.
export const settingsOf = (input, run, uses = Object.keys(ROLES)) => Effect.gen(function* () {
  const settled = yield* step.try("settings", { returns: Settings, retry: READ_RETRY }, input.parent
    ? handedBy(input.parent.run)
    : tryPromise(async () => chosenIn(await loadSettings(), input, uses)));
  if (settled.outcome === "failed") return yield* T3.stop(settled.reason);
  openAt(run.id, settled.value.url);
  return settled.value;
});

const selection = ({ instances }, { client, model, effort }) =>
  ({ instanceId: instances[client], model, options: [{ id: CLIENTS[client].option, value: effort }] });
// What a new session of a role is started with. `choice` replaces parts of the role for this one.
export const sessionOf = (settings, role, choice) => ({
  client: { ...settings.roles[role], ...choice }.client,
  model: selection(settings, { ...settings.roles[role], ...choice }),
  preset: presetOf(role),
});
