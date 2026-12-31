# T3 workflows

Workflows for T3 Code that take a task from a brief to reviewed commits. Agents develop them here. They run on other
projects.

| Before you change | Read |
| --- | --- |
| A workflow, or anything in `src/`, `prompts/`, or `bin/` | [Architecture](engineering/docs/architecture.md) for the module, and the [decisions](engineering/docs/decisions.md) |
| A step, a schema, a prompt, or `version` | [Change a workflow](engineering/docs/changing.md) |
| A test or the scheduler trial | [Tests](engineering/docs/tests.md) |
| An input, a setting, or what a project provides | The [guide](docs/README.md) that describes it |

- Use Bun for all JavaScript and TypeScript: `bun install`, `bun <script>`, `bun run --bun <tool>`. Never call `node`, `npm`,
  `npx` or `pnpm`, and add none of them to `mise.toml`. Start a program of `bin/` as the
  [decision](engineering/docs/decisions.md#default-runtime-for-scripts) says.
- Run `mise run setup` once per checkout and `mise run check` before you push.
- Resolve project commands in [one module](src/project/scripts.mjs). Test the [mise layout](docs/connect.md#give-a-project-its-checks)
  without `t3.json`, including [worktree setup](docs/product.md) and [stand tasks](docs/stand.md).
- Take the owner's decisions as given. Propose neither their removal nor an alternative they reject.
- Keep the names of real people, repositories, and machines out of files. Examples use `octocat` and `shop`.
- Never run a workflow on the T3 server you work in.
  [Tests](engineering/docs/tests.md#try-real-sessions) shows how to start a separate one.
- Write commit subjects as Conventional Commits.
