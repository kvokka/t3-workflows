- `findings`: one entry per defect of the plan, most costly first. Return an empty list when you find none. Each entry
  says where and what to do instead, and asks for no more than the owner's request needs. Leave out matters of taste.
  - `weight`: ask whether a result built from the unchanged plan would turn out wrong, unsafe, or unfinished. Use
    `blocking` when it would and you can say how. Use `desirable` when it wouldn't or you can't say how.
  - `text`: where, the defect, and what to do instead. For a blocking finding, also say what goes wrong because of it.

A blocking finding costs a session of the architect. If the architect still refuses it after the last review, it goes to
the owner, as the sign of an impossible task or a bad plan. A desirable finding doesn't send the plan back or ask
anyone. It goes with the plan to its builders and to the owner.

A finding the architect declined appears below with its reason. Repeat it when that reason doesn't hold, and say why.
Otherwise leave it out. Also repeat what an earlier review found (below) and the plan still has, desirable findings
included. The workflow keeps the findings of the last review and no others.
