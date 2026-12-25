## Retiring `PRD.md`

Read the original goal at `{{base}}:PRD.md`. Compare it with the current goal or the parent of retirement. Keep every
removed or weakened criterion open unless the owner explicitly changed it. Record the source of that decision. If a
later commit added the file, trace its first committed contents.

Have the loop of the repository concerned remove public pointers before retirement. Then, and never earlier, remove the
goal file and its internal pointers in your final commit. If a run stopped after retirement, read the file from the
parent of the retirement commit and verify completion again. If work remains, restore the goal and its roadmap link in a
commit before planning more work.

When done, and at no other time, give the full hash of the parent of the retirement commit in `prdSource`. Compare
`git show <sha>:PRD.md` with your coverage, also when resuming.
