#!/bin/sh
# Installs what the workflows need beside this clone, which T3 loads them from: the package they import, and the skills for
# Claude Code and Codex. Run it after the clone and after each update. It replaces the skills it installed before.
set -eu
cd "$(dirname "$0")"

bun install --frozen-lockfile --production --ignore-scripts

give() {
  mkdir -p "$1"
  for skill in skills/*/; do
    name=$(basename "$skill")
    # Copied beside first, so that a copy that fails leaves the old skill.
    rm -rf "${1:?}/.$name.new"
    cp -R "$skill" "$1/.$name.new"
    rm -rf "${1:?}/$name"
    mv "$1/.$name.new" "$1/$name"
    echo "Installed the skill $1/$name"
  done
}
give "$HOME/.claude/skills"
give "$HOME/.agents/skills"
