Call `create_goal` once with a short `objective` that states this task and the handoff below. Keep the requirements in
this brief. Continue the same goal on automatic continuation. Call `update_goal` to mark it complete in the same turn as
the handoff, right before you submit the result.

For every native `spawn_agent` call, set `fork_turns="none"` and omit `model`. An agent you call by its name already has
an effort. For any other, choose `low` for a narrow question with an easy check, `medium` to trace behaviour across
components, and `high` for competing explanations or costly mistakes.

Past 272,000 tokens of context every token of this session costs double. Read big files by range, delegate large inputs,
and hand off with `ci` when the context nears that size. A fresh coder goes on from your report.
