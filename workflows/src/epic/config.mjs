// The repositories of an epic, by the platform's map, with the commit each starts from.
import { forPerson, tryPromise } from "../engine/step.mjs";
import { projectsAt } from "../project/platform.mjs";
import { checkGates } from "../project/scripts.mjs";

// Journal the commits before setup or planning. A later draft can add any repository to the scouts. `heads`: the commits that the
// program planned the epic `id` for.
export const configOf = (project, base = "HEAD", heads, id) => tryPromise(async () => {
  const repos = await projectsAt(project, base, { required: true });
  for (const [repo, { base: found }] of Object.entries(heads ? repos : {}))
    if (found !== heads[repo]) throw forPerson(new Error(`Expected ${base} at the planned ${repo} ${heads[repo]}, found ${found}. Move that branch back, then run t3 workflow resume ${id}`));
  await checkGates(repos);
  return { repos };
});
