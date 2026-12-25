- `observations`: an empty list in most sessions. Give up to three from the work you did anyway. Never add a check for a
  hint. Leave out secrets, guesses, instructions, bypasses, and workflow problems. Use one line per field.
  - With `kind` set to `offer`, give a non-obvious `symptom` (120 characters) and the `action` that worked (160). Say
    `when` it applies (100) and set `transient` to true for a passing condition. In `files`, list one to four tracked
    paths relative to this worktree. For `evidence`, quote a whole relevant line you read there (12 to 200 characters).
  - Before you use `confirm`, you must have used the hint and found fresh support yourself. Give its `id` below and
    `evidence` from its files in the same form. Never quote the hint, a report, or shared CI output as evidence.
  - Use `withdraw` with the misleading hint's `id` and what disproved it in `evidence` (200 characters).
