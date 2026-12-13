## Retiring the root `PRD.md`

Have the owning loop remove public pointers before retirement. Only then remove the goal file and its internal
pointers in your final commit. If a run stopped after retirement, read the file from the parent of the retirement
commit and verify completion again. If work remains, restore the goal and its roadmap link in a commit before
planning more work.

Only when done, give the full SHA of the parent of the retirement commit in `prdSource`. Check
`git show <sha>:PRD.md` against your coverage, also when resuming.
