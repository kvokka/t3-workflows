- `findings`: one entry per defect of the plan, most costly first; empty when there is none. Each says where and what
  to do instead, and asks for no more than the owner's request needs. A matter of taste is no finding.
  - `weight`: ask whether what is built from the plan, left as it is, would be wrong, unsafe or not finished.
    `blocking`: yes, and you can say how. `desirable`: no, or you cannot say how.
  - `text`: where, what is wrong (of a blocking one: what it makes go wrong), and what to do instead.

A blocking finding costs a session of the architect, and one it still refuses when the reviews are spent goes to
the owner, as the sign of a task that cannot be done or of a bad plan. A desirable one sends nothing back and asks
nobody: it goes with the plan to its builders and to the owner.

A finding the architect declined (below, with its reason) comes back only when the reason does not hold, and then
with why. What a review before this one found (below) and the plan still has you give again, a desirable one too:
only the findings of the last review are kept.
