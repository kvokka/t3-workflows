## How this milestone is built

The root names several repositories, so an epic builds the milestone: its own architect reads `task`, splits it
across the repositories and plans each part, with the seams between them, and each repository builds its part in a
review loop of its own.

- `task` is for that architect. Not how to split the work across the repositories; and how it is checked is for the
  epic's criteria, which its architect writes.
- An epic adds or changes at most two or three interfaces between repositories. Its fixed cost comes on top of a
  milestone's: its scouts, its plan and the reviews of that plan.
- The epic's architect may plan a first part of the milestone and leave the rest out: the report of the next run
  then names what it left out.
