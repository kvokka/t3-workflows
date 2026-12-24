# Progress

A session whose context was compacted goes on from here. Newest state only.

## Cycle 1, implementer turn

### Done

- Read the brief, the laws, the whole source at `source_commit` and T3's workflow guide.
- Imported the source with its history, 381 commits, without secrets.
- Moved it into modules by responsibility under `workflows/src/`, tests under `tests/`. `.dependency-cruiser.mjs`
  holds the allowed directions.
- New contract: settings file, roles and presets, platform map, revision files, trusted users, portable saved input.
  Dropped: see `behaviour.md`.
- Prompts rewritten without what the laws say. 618 tests pass in random order with Effect's real codecs.

### Next

1. Project setup: hooks, Renovate, `t3.json`, `AGENTS.md`, CI, documentation checks.
2. Adapt the scheduler trial in `tests/trial/`, add an accepted `/t3` command, an unknown settings key and an edit of the
   settings during a run.
3. Write `docs/`, `engineering/docs/` and the skills.
4. Run the scenarios of the brief on a test server and record them in `evidence.md`.
5. Go through every law once more, then hand over.

### To tell the owner

- `~/.config/engineering-principles/trusted-users.toml` on this machine still lists `kvokka-agent`. The dotfiles already
  dropped it: `chezmoi apply` brings the change.
- Engineering Principles is a private repository, so this public one can use neither its Git hooks nor its Actions in CI.
