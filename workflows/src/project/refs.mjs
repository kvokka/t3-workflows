// The revisions a session reads the other repositories of its product at, in the form Engineering Principles takes them.
import { privateFile } from "../engine/scratch.mjs";
import { tryPromise } from "../engine/step.mjs";
import { PLATFORM } from "./platform.mjs";
import { connectedTo } from "./principles.mjs";

// The revision file of each repository of `projects` that takes one: `refs` gives the branch or commit every repository
// stands at. The active repository is read from its own checkout. The files go with the run's other private files.
export const writeRefs = (runId, projects, refs) => Effect.gen(function* () {
  const files = {};
  for (const [repo, { path, base }] of Object.entries(projects)) {
    if (repo !== PLATFORM && !(yield* tryPromise(() => connectedTo(path, base, projects[PLATFORM].path)))) continue;
    const others = Object.keys(projects).filter((other) => other !== repo);
    if (!others.length) continue;
    files[repo] = yield* privateFile(runId, `refs-${repo}`, "toml", `[refs]\n${others.map((other) => `${other} = ${JSON.stringify(refs[other])}`).join("\n")}\n`);
  }
  return files;
});
