#!/bin/bash
# Passes the call on to GitHub as ../gh.mjs plays it. A run first reads the help to see whether `gh` is new enough.
set -eu
case "$*" in *--help)
    echo blockedBy parent subIssues
    exit
    ;;
  "auth token "*)
    echo token
    exit
    ;;
esac
exec 3<>"/dev/tcp/127.0.0.1/$(<"$HOME/github-port")"
printf '%s\0' "$#" "$PWD" "${GH_REPO-}" "${TRIAL_LOGIN-}" "$@" >&3
IFS= read -r code <&3
if test "$code" = 0; then exec cat <&3; fi
cat <&3 >&2
exit "$code"
