// The repositories of an epic, by the platform's map, with the commit each starts from.
import { tryPromise } from "../engine/step.mjs";
import { projectsAt } from "../project/platform.mjs";
import { checkGates } from "../project/scripts.mjs";

// Journal the commits before setup or planning. A later draft can add any repository to the scouts.
export const configOf = (project, base = "HEAD", heads) => tryPromise(async () => {
  const repos = await projectsAt(project, base, { required: true });
  for (const [repo, { base: found }] of Object.entries(heads ? repos : {}))
    if (found !== heads[repo]) throw new Error(`Expected ${base} at the planned ${repo} ${heads[repo]}, found ${found}.`);
  await checkGates(repos);
  return { repos };
});
