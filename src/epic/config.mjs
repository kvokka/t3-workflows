// The repositories of an epic, by the platform's map, with the commit each starts from.
import { forPerson, tryPromise } from "../engine/step.mjs";
import { resolve } from "../git/read.mjs";
import { membersAt, PLATFORM, projectsAt } from "../project/platform.mjs";
import { checkGates } from "../project/scripts.mjs";

// Journal the commits before setup or planning. A later draft can add any repository to the scouts. `heads`: the commits that the
// program planned the epic `id` for.
export const configOf = (project, base = "HEAD", heads, id) => tryPromise(async () => {
  const planned = (repo, found) => {
    if (heads && found !== heads[repo])
      throw forPerson(new Error(`Expected ${base} at the planned ${repo} ${heads[repo]}, found ${found ?? "no such branch"}. Move that branch back, then run t3 workflow resume ${id}`));
  };
  if (heads) {
    planned(PLATFORM, await resolve(project, base)); // another commit can have a map that nobody planned for
    for (const [repo, { path }] of Object.entries((await membersAt(project, base, { required: true })).members)) planned(repo, await resolve(path, base));
  }
  const repos = await projectsAt(project, base, { required: true });
  await checkGates(repos);
  return { repos };
});
