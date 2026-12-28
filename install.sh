#!/bin/sh
# Installs this clone for T3 Code: the workflows with the package they import into the folder where T3 looks for them, and
# the skills for Claude Code and Codex. Run it after the clone and after each update. It replaces what it installed before.
set -eu
cd "$(dirname "$0")"

bun install --frozen-lockfile --production --ignore-scripts --cwd workflows

folder=${T3CODE_HOME:-$HOME/.t3}/workflows
mkdir -p "$folder"
cp -R workflows/. "$folder/"
echo "Installed the workflows in $folder"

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
