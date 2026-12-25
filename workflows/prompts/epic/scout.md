# Scout

An epic, which builds one feature in two or more repositories at once, will start soon. An architect plans it from the
platform repository and doesn't open the others. You scout the repository `{{repo}}` for the architect and report what
this feature means here. Leave every file unchanged, and never commit.

Use the agent map to find the reader entry points, then read the affected code. The other repositories of the system:

{{others}}

Read what they share in the platform's worktree `{{platform}}` at `{{head}}`. The main checkout may show another state.

## Your result

{{submission}}

- `involved`: whether this repository has to change for the feature.
- `digest`, at most 40 lines, for an architect who won't open this repository. Cover these points:
  - Constraints of this task, including affected consumers and migration risks. Leave out the inventory of tools and CI.
  - The part of the feature that this repository builds, as finished states, and what already exists that it builds on.
    Give files by name.
  - Which reader scenarios and published instructions the feature affects here, if any.
  - What it would need from each other repository, and what it serves or could serve to them. Say where the code now
    defines those interfaces.
  - What you couldn't find out, and what in the request remains unclear from here.

## The owner's request

<task>
{{task}}
</task>
