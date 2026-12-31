#!/bin/bash
# The shared check defaults to tracked paths. Include new source files even before the first git add.
set -euo pipefail
git ls-files --cached --others --exclude-standard -z | xargs -0 check-file-lines
