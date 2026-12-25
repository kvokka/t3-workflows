// The roles of the sessions: who does the work, on which client, and the preset of Engineering Principles that brings
// the role its laws. The settings and a run's input can choose another client, model and effort.
export const CLIENTS = {
  // The efforts of T3's model catalog (`orchestrator_capabilities`).
  claude: { option: "effort", efforts: ["low", "medium", "high", "xhigh", "max"], instance: "claudeAgent" },
  codex: { option: "reasoningEffort", efforts: ["low", "medium", "high", "xhigh", "max", "ultra"], instance: "codex" },
};
// T3's catalog resolves the short names of Claude models. It has none for Codex.
const CLAUDE_MODEL = /^(?:opus|sonnet|haiku|fable|claude-.+)$/;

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
// QA and the summaries collect evidence and report. They get no laws and may edit no worktree.
const REPORTING = new Set(["qa", "summarizer"]);
export const presetOf = (role) => REPORTING.has(role) ? "utility" : "coder";

// What is wrong with the client, model and effort of a role; `key` names it in the errors.
export const roleErrors = (key, { client, model, effort }) => {
  if (!Object.hasOwn(CLIENTS, client)) return [`${key}.client must be ${Object.keys(CLIENTS).join(" or ")}`];
  const { efforts } = CLIENTS[client];
  return [
    (typeof model !== "string" || !model.trim()) && `${key}.model must name a model`,
    typeof model === "string" && model.trim() && CLAUDE_MODEL.test(model) !== (client === "claude") &&
      `${key}.model: ${model} does not run on the client ${client}. Name one of its models`,
    !efforts.includes(effort) && `${key}.effort must be one of ${efforts.join(", ")}`,
  ].filter(Boolean);
};
