// The settings of a run: read once in its first step and kept in its journal, so that a later edit reaches new runs only.
// A run hands its own on to the runs it waits for.
import { openAt } from "../engine/links.mjs";
import { READ_RETRY, step, tryPromise } from "../engine/step.mjs";
import { chooseRoles, loadSettings } from "./file.mjs";
import { checkInstances } from "./instances.mjs";
import { CLIENTS, presetOf, roleErrors, ROLES } from "./roles.mjs";

const S = Schema;

const Role = S.Struct({ client: S.String, model: S.String, effort: S.String });
export const Settings = S.Struct({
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

// The roles of the settings `own` with what a run's input chooses, and why that cannot work, if it cannot.
export const chosenIn = (own, { roles, planReviewers = [] }) => {
  const chosen = chooseRoles(own.roles, roles);
  for (const [i, choice] of planReviewers.entries())
    chosen.errors.push(...roleErrors(`planReviewers[${i}]`, { ...chosen.roles.plan_reviewer, ...choice }));
  return { roles: chosen.roles, invalid: chosen.errors.length ? `The run's input: ${chosen.errors.join("; ")}.` : undefined };
};
const read = async ({ settings, ...input }, sessions) => {
  const own = settings ?? await loadSettings();
  const { roles, invalid } = chosenIn(own, input);
  if (invalid) throw new Error(invalid);
  if (sessions) {
    const reviewers = (input.planReviewers ?? []).map((choice) => ({ ...roles.plan_reviewer, ...choice }));
    await checkInstances(own.instances, [...Object.values(roles), ...reviewers]);
  }
  return { ...own, roles };
};
// The first step of every run. Settings that cannot be used end it before any session. `sessions`: whether it starts one.
export const settingsOf = (input, run, { sessions = true } = {}) => Effect.gen(function* () {
  const settled = yield* step.try("settings", { returns: Settings, retry: READ_RETRY }, tryPromise(() => read(input, sessions)));
  if (settled.outcome === "failed") return yield* T3.stop(settled.reason);
  openAt(run.id, settled.value.url);
  return settled.value;
});

const selection = ({ instances }, { client, model, effort }) =>
  ({ instanceId: instances[client], model, options: [{ id: CLIENTS[client].option, value: effort }] });
// What a new session of a role is started with. `choice` replaces parts of the role for this one.
export const sessionOf = (settings, role, choice) => ({
  model: selection(settings, { ...settings.roles[role], ...choice }),
  preset: presetOf(role),
});
