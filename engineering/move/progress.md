# Progress

A session whose context was compacted goes on from here. Newest state only.

## Cycle 1, implementer turn

### Done

- Imported the source at `source_commit` with its history and moved it into modules by responsibility.
- New contract with projects, settings file, presets, trust, guides, checks, hooks and CI. See `behaviour.md`.
- Two reviews by fresh agents before the counted runs. Their findings are fixed in `93c5e59`, `a17790b` and `919385c`.
- All scenarios of the brief passed on a test server at `919385c`. See `evidence.md`.

### Next

Hand over. Later commits of this turn change documents alone.

### Known and left

- The closing comment of a milestone says `passed: passed: CI 1/15 …`, the word twice. A repair needs the program scenario
  again, so it waits for the next change of that code.

### To tell the owner

1. `~/.config/engineering-principles/trusted-users.toml` on this machine still lists `kvokka-agent`. The dotfiles already
   dropped it: `chezmoi apply` brings the change.
2. Engineering Principles is a private repository, so this public one can use neither its Git hooks nor its Actions in CI,
   and a reader needs access to install it.
3. The Renovate app, the protection of `main` and the settings of Actions need the owner.
4. The dotfiles will have to supply `t3-workflows/settings.toml` with the instances, the language, the address of T3, the
   identity and the repositories of the commands.
5. The old rule that the workflows keep nothing for an older version now has an exception for the records a program goes on
   from, by the plugin's law on migrations. The owner may want the old rule back.
