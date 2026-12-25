// A program can move to another checkout with its neighbours. Record each member's
// location relative to the platform so a shared starting commit cannot stand in for its identity.
import { createHash } from "node:crypto";
import { realpath } from "node:fs/promises";
import { relative } from "node:path";
import { selectSource } from "../git/source.mjs";
import { markerLine, markerParts } from "../github/markers.mjs";
import { checkRoadmap } from "../project/goal.mjs";
import { MAP, MEMBER, membersAt, PLATFORM } from "../project/platform.mjs";

// The same identifier appears in Git refs and the program's issue markers.
export const programId = /^[\w-]+$/;

// A symlink can resolve outside the project. Keep those directory names off GitHub.
const fingerprint = (path) => createHash("sha256").update(path).digest("hex");
export const basePair = (name, { head, path }) => `${name}=${head}:${fingerprint(path)}`;

export const basesFrom = (branch, bodies) => {
  const records = Object.create(null);
  for (const body of bodies) {
    const [kind, id, action, ...pairs] = markerParts(body);
    if (kind !== "program" || `program/${id}` !== branch || action !== "bases") continue;
    for (const pair of pairs) {
      const [, name, head, digest] = /^([^=]+)=([0-9a-f]{40}):([0-9a-f]{64})$/.exec(pair) ?? [];
      const prior = records[name];
      if (!name || !MEMBER.test(name) || (prior && (prior.head !== head || prior.digest !== digest)))
        throw new Error(`Invalid or conflicting starting records for ${branch}. Check its starting commits on the program issue.`);
      records[name] = { head, digest };
    }
  }
  return records;
};

// The starting records of a program on its issue `url`. `own` are the comments a run wrote there, and `claimed` those that
// carry a marker, with that proof or without. With records among the claimed alone the program would seem to have no
// start, and going on would begin it anew.
export const startsOf = (branch, url, own, claimed) => {
  const records = basesFrom(branch, own);
  if (Object.keys(records).length) return records;
  const start = `<!-- t3 ${branch.replace("/", " ")} bases `;
  if (claimed.some((body) => markerLine(body).startsWith(start)))
    throw new Error(`This T3 server wrote no record of ${branch} on ${url} and cannot prove those it finds there. ` +
      "Name the SSH key that signed them as commands.identity in the settings, or start a new program from the branches.");
  return records;
};

export const requireMembers = (members, repos) => {
  const missing = Object.keys(members).filter((name) => name !== PLATFORM && !Object.hasOwn(repos, name));
  if (missing.length) throw new Error(`Restore ${missing.join(", ")} in ${MAP}. A program cannot remove or rename its repositories.`);
};

const checkMembers = async (project, records, repos) => {
  requireMembers(records, repos);
  const from = await realpath(project);
  const paths = {};
  for (const [name, path] of Object.entries({ ...repos, [PLATFORM]: project })) {
    const place = relative(from, await realpath(path)) || ".";
    const known = records[name];
    if (known && known.digest !== fingerprint(place))
      throw new Error(`Restore the place of ${name} in ${MAP}. ${place} differs from the program's starting record.`);
    paths[name] = place;
  }
  return paths;
};

// Every repository with the commit the program goes on from. Recovery reads the map at the platform's own commit. Setup
// checks every journalled commit again without fetching or switching to a different map after a pause.
export const selectProjects = async (project, branch, records, base, { goal, start, resume, localOnly } = {}) => {
  const projects = {};
  const select = async (name, path) => {
    const { head, local, tip } = await selectSource(path, branch, records[name], name === PLATFORM ? start ?? base : base, { localOnly });
    if (resume && head !== resume.heads[name])
      throw new Error(`${name} changed during recovery. Start a new run to read the program history again.`);
    projects[name] = { path, base: head, local, tip };
  };
  await select(PLATFORM, project);
  const commit = projects[PLATFORM].base;
  await checkRoadmap(project, commit, goal);
  const repos = resume?.repos ??
    Object.fromEntries(Object.entries((await membersAt(project, commit)).members).map(([name, { path }]) => [name, path]));
  const paths = await checkMembers(project, records, repos);
  for (const [name, path] of Object.entries(repos)) await select(name, path);
  return { repos, projects, paths };
};
