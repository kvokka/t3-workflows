// The roles of the sessions: who does the work, on which client, and the preset of Engineering Principles that brings
// the role its laws. The settings and a run's input can choose another client, model and effort.

// `option`: T3's name for the effort of the client's models. `instance`: the provider instance that T3 brings along for
// it, also T3's name for the kind of client.
export const CLIENTS = {
  claude: { option: "effort", instance: "claudeAgent" },
  codex: { option: "reasoningEffort", instance: "codex" },
};

const claude = (model) => ({ client: "claude", model, effort: "high" });
const codex = (model, effort = "high") => ({ client: "codex", model, effort });
const ASTRA = "gpt-6.3-astra";
const TERRA = "gpt-6.1-terra";
export const ROLES = {
  architect: codex(ASTRA),
  plan_reviewer: claude("opus"),
  scout: claude("sonnet"),
  seam: claude("opus"),
  seam_reviewer: codex(ASTRA),
  coder: codex(ASTRA),
  reviewer: claude("opus"),
  qa: codex(TERRA, "medium"),
  summarizer: codex(TERRA),
};
// The roles each workflow starts sessions for, itself or through the runs it starts.
export const ROLES_OF = {
  "review-loop": ["coder", "reviewer", "summarizer"],
  epic: Object.keys(ROLES).filter((role) => role !== "qa"),
  program: Object.keys(ROLES),
};
// QA and the summaries collect evidence and report. They get no laws and may edit no worktree.
const REPORTING = new Set(["qa", "summarizer"]);
export const presetOf = (role) => REPORTING.has(role) ? "utility" : "coder";

// What is wrong with the client, model and effort of a role as a text; `key` names it in the errors. Whether the client
// has that model with that effort is for the catalog of its instance to say (instances.mjs).
export const roleErrors = (key, { client, model, effort }) => [
  !(typeof client === "string" && Object.hasOwn(CLIENTS, client)) && `${key}.client must be ${Object.keys(CLIENTS).join(" or ")}`,
  !(typeof model === "string" && model.trim()) && `${key}.model must name a model`,
  !(typeof effort === "string" && effort.trim()) && `${key}.effort must name an effort`,
].filter(Boolean);
