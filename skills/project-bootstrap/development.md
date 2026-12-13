# Development

<Describe the stack, local prerequisites, setup and entry points. Link each area to its code,
test coverage and CI evidence. Link [writer responsibilities](rules-docs.md#editing) and
[owner decisions](decisions.md) where they apply.>

## Tasks

<Keep the project's commands. Link each to its task definition, e.g. `[source](../mise.toml)`,
and any runner it calls. Link workflow scripts to `t3.json`. Give a working example of each
filter with the cases it selects. Include measured times where available.>

| Command | What it runs |
|---|---|
| `mise run setup` | Locked dependencies and [commit hooks](rules-code.md#commit-hooks) |
| `mise run test:unit -- FILTER` | Matching unit tests |
| `mise run test:acceptance -- FILTER` | Matching acceptance scenarios |
| `mise run test:e2e -- FILTER` | Requested tests on a running stand. The `stack-e2e` script passes names after `--`. Omit names for all tests |
| `mise run test:load` | Load tests outside the gate |
| `mise run ci:fix` | Deterministic lint fixes before the gate |
| `mise run lint` | Hooks over the whole repository and read-only lint checks |
| `mise run build` | The product build |
| `mise run docs:build` | The book from a clean checkout |
| `mise run docs:check` | Prose, links and anchors, including the rendered book |
| `mise run infra:bootstrap` | The owner's [initial infrastructure setup](bootstrap.md) |
| `mise run ci` | The full gate used by the workflow and hosted CI |

Follow the [test rules](rules-tests.md#what-to-run-and-when) before running a command.

## Time limits

<Use the project's actual limits and link the runner that enforces them.>

| Variable | Default in seconds | Scope |
|---|---|---|
| `TEST_BUDGET_SECONDS` | 20 | Each test |
| `CI_BUDGET_SECONDS` | 300 | The gate or a filtered unit or acceptance run, including the build |
