# Stand diagnostics

Run `node ~/.t3/workflows/lib/stand-diagnostics.mjs` on the T3 server as its user with its Docker context.

The report follows every page of `t3 workflow list`. For each saved stand it shows its owning program run, the presence of that run's T3 result, and other program
runs linked by the program tag or a direct `result.next` reference. A program can stop with an empty result. Read
the status of the owner and its continuations to see whether work is still underway. A retired run cannot resume.

The Docker count comes from `docker ps` in the current context, filtered by the Compose project label matching
the stand ID. A positive count warrants checking the matching containers. Zero leaves other project names, Docker
contexts and resources unaccounted for. A terminal run with zero matches can leave a stale record.

Use the server's `T3CODE_HOME` (default `~/.t3`). Log names come from
`$T3CODE_HOME/workflow-files/<run>/stand-<id>/<attempt>/` for the saved stand. An owner preview uses
`<milestone>` or `<milestone>-again<round>`. A check uses `<milestone>-<check>`, with `-written` after
writing the tests or `-fixed` after repairing startup. The workflow writes the files after a script exits.
A retry of `stack-down` appends to its output and log. An E2E retry has its own `stack-e2e-<milestone>-<check>-again`
files alongside the original `stack-e2e` output and log. The report reads directory entries only and omits stored environments, result values and log contents.
