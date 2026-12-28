// What T3 found out about the instances it brings along, as it keeps it in `caches/<instance>.json`: both clients are
// there and signed in. A test finds it without such a file in its own T3CODE_HOME, and `catalogs` empty plays a server
// that has not looked yet.
const offered = (option, slug, efforts, more) => ({
  slug, name: slug, isCustom: false, ...more,
  capabilities: { optionDescriptors: efforts.length ? [{ id: option, label: "Reasoning", type: "select", options: efforts.map((id) => ({ id, label: id })) }] : [] },
});
const provider = (instanceId, models) => ({
  instanceId, driver: instanceId, enabled: true, installed: true, version: "9.0.0", status: "ready",
  auth: { status: "authenticated" }, checkedAt: "2026-01-02T03:04:05.000Z", models, slashCommands: [], skills: [],
});
const CLAUDE = ["low", "medium", "high", "xhigh", "max", "ultrathink"];
const CODEX = ["low", "medium", "high", "xhigh", "max"];
export const catalogs = {
  claudeAgent: provider("claudeAgent", [
    offered("effort", "claude-opus-5-6", CLAUDE, { aliases: ["opus", "opus-5.6"] }),
    offered("effort", "claude-sonnet-5-6", CLAUDE, { aliases: ["sonnet", "sonnet-5.6"] }),
    offered("effort", "claude-haiku-5-5", CLAUDE, { aliases: ["haiku", "haiku-5.5"] }),
    offered("effort", "claude-haiku-4-5", [], { aliases: ["haiku-4.5"], isLegacy: true }),
  ]),
  codex: provider("codex", [
    offered("reasoningEffort", "gpt-6.3-astra", [...CODEX, "ultra"]),
    offered("reasoningEffort", "gpt-6.1-terra", [...CODEX, "ultra"]),
    offered("reasoningEffort", "gpt-6-luna", CODEX),
  ]),
};
