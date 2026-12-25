// The settings of a run: read once and kept in its journal, so that a later edit reaches new runs only. The runs it waits
// for take the same ones.
import { beginExecution, endExecution, Started, startedSessions } from "../engine/executions.mjs";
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

// The settings of a run by its id, from its start to its end. The runs it starts take them from here: only the reservation
// of a child proves whose they are, so an input never carries them. What a run writes on GitHub is signed with their key,
// also at its end, when its journal can no longer be read. `since`: when it began, in milliseconds. `issue`: the address that
// its input names, for whoever looks for the runs of an issue.
const KEPT = "run-settings/";
const Kept = S.Struct({ settings: Settings, since: S.Number, issue: S.optional(S.String) });
const keptOf = (run) => T3.store.entry(KEPT + run, Kept);
// The last thing a run does, after its children have ended and its last word is on GitHub.
export const forgetSettings = (run) => Effect.andThen(Effect.sync(() => endExecution(run)), keptOf(run).delete);
// Null without a key, and for a run that was cancelled before it had its settings.
export const identityOf = (run) => Effect.map(keptOf(run).get, (kept) => Option.getOrNull(kept)?.settings.commands.identity ?? null);
// The issue that a run was started with, undefined without one.
export const issueGiven = (run) => Effect.map(keptOf(run).get, (kept) => Option.getOrNull(kept)?.issue);
// The runs that began an hour ago or more and whose end is still due: at work, or given up by T3. A younger one is at work
// or about to end. A record in another form is of no version that this one could clean up after.
const LATE = 60 * 60_000;
export const unendedRuns = () => Effect.map(T3.store.entries(KEPT, S.Json), (all) =>
  all.filter(({ value }) => Date.now() - value?.since > LATE).map(({ key }) => key.slice(KEPT.length)));
const handedBy = (parent) => Effect.flatMap(keptOf(parent).get, (kept) => Option.isSome(kept) ? Effect.succeed(kept.value.settings)
  : Effect.fail(new Error(`The run ${parent} that started this one left no settings for it. Start the work again with a new run in its place`)));

// The first step of a run that starts by itself. Settings that cannot be used end it before any session. A run with a
// parent proves its reservation first (`awaitHandoff`) and takes the settings of that parent, which has checked them.
export const settingsOf = (input, run, uses = Object.keys(ROLES)) => Effect.gen(function* () {
  const settled = yield* step.try("settings", { returns: Settings, retry: READ_RETRY }, input.parent
    ? handedBy(input.parent.run)
    : tryPromise(async () => chosenIn(await loadSettings(), input, uses)));
  if (settled.outcome === "failed") return yield* T3.stop(settled.reason);
  openAt(run.id, settled.value.url);
  const execution = beginExecution(run.id);
  const first = yield* step("settings-kept", { returns: S.String }, Effect.gen(function* () {
    yield* keptOf(run.id).set({ settings: settled.value, since: Date.now(), ...(input.issue && { issue: input.issue }) });
    return execution.id;
  }));
  // After a restart of the server only T3 knows which sessions it has started.
  if (first !== execution.id && !execution.again && uses.length)
    for (const { name, ended } of yield* step(`started/${execution.id}`, { returns: Started, retry: READ_RETRY }, startedSessions(run.id))) execution.begun.set(name, ended);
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
