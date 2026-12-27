#!/bin/sh
# Installs the Git hooks of this checkout, and fails unless Git finds each of them. A hooks folder of the machine can lack one.
set -eu

# A hooks path of the machine already hands both stages to prek.
git config core.hooksPath >/dev/null || prek install

folder=$(git rev-parse --path-format=absolute --git-path hooks)
missing=
for hook in pre-commit commit-msg; do
  # An older Git has no list of hooks.
  git hook list "$hook" >/dev/null 2>&1 || test -x "$folder/$hook" || missing="$missing $hook"
done
test -z "$missing" || {
  echo "The hooks folder $folder lacks$missing. Call prek from there, or unset core.hooksPath and run this again." >&2
  exit 1
}
