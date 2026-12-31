#!/bin/sh
# A Codex without plugins that has the hook for sessions which only read. T3 asks its app server too, by another name,
# and learns at once that this one is of no use to it.
set -eu
case "$*" in
"plugin list --json --disable remote_plugin")
    echo '{"installed":[]}'
    ;;
app-server)
    read -r first
    case "$first" in *t3-workflows*) ;; *) exit 1 ;; esac
    while read -r line; do
        case "$line" in *hooks/list*)
            printf '{"id":2,"result":{"data":[{"hooks":[{"eventName":"preToolUse","enabled":true,"trustStatus":"trusted","matcher":"*","command":"%s"}]}]}}\n' \
                "'$T3CODE_HOME/workflows/bin/read-only.mjs'"
            ;;
        esac
    done
    ;;
*)
    exit 1
    ;;
esac
