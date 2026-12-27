# Tests

The checks of this repository that run code. [Test the workflows](../engineering/docs/tests.md) explains how to run and write
them.

| Here | Purpose |
| --- | --- |
| `*.mjs` | The commands behind the tasks `lint`, `test`, `audit` and `docs` |
| `hooks.sh` | The part of the task `setup` that installs and checks the Git hooks |
| `support/` | Played T3, GitHub and repositories for the tests |
| `trial/` | The trial on T3's real scheduler |
| Other folders | Tests of the module of `workflows/src/` with the same name, of the tools in `bin/` and of the commands here, and of the `guides` |

T3 never loads this folder. Nothing in `workflows/` may import from it.
