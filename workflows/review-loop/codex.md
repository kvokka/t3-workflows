Call `create_goal` once with a short objective naming this task and the handoff below. Keep the requirements
in this brief. Continue the same goal on automatic continuation. Call `update_goal` to mark it complete
in the same turn as the handoff, just before submitting the result.

Keep your own reasoning effort high. For every native `spawn_agent` call, set `fork_turns="none"` and
omit `model`. Give each agent only its assignment, constraints and relevant evidence. Use the named
`helper` and `writer` roles with their configured effort. For other subagents, set `reasoning_effort`
at launch. Choose `low` for a narrow question with an easy check, `medium` to trace behaviour across
components and `high` for competing explanations, costly mistakes or uncertainty.
