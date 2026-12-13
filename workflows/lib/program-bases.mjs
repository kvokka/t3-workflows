// A program can move to another checkout with its neighbours. Record each member's
// location relative to the root so a shared starting commit cannot stand in for its identity.
import { createHash } from "node:crypto";
import { realpath } from "node:fs/promises";
import { relative } from "node:path";
import { markerParts } from "./markers.mjs";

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
      const [, name, head, digest] = /^([a-z0-9][a-z0-9_-]*)=([0-9a-f]{40}):([0-9a-f]{64})$/.exec(pair) ?? [];
      const prior = records[name];
      if (!name || (prior && (prior.head !== head || prior.digest !== digest)))
        throw new Error(`Invalid or conflicting starting records for ${branch}. Check its starting commits on the program issue.`);
      records[name] = { head, digest };
    }
  }
  return records;
};

export const requireMembers = (members, repos) => {
  const missing = Object.keys(members).filter((name) => name !== "root" && !Object.hasOwn(repos, name));
  if (missing.length) throw new Error(`Restore ${missing.join(", ")} in epic.json. A program cannot remove or rename its repositories.`);
};

export const checkMembers = async (root, records, repos) => {
  requireMembers(records, repos);
  const from = await realpath(root);
  const paths = {};
  for (const [name, repo] of Object.entries({ ...repos, root })) {
    const path = relative(from, await realpath(repo.path ?? repo)) || ".";
    const known = records[name];
    if (known && (known.digest ? known.digest !== fingerprint(path) : known.path !== path))
      throw new Error(`Restore the path for ${name} in epic.json. ${path} differs from the program's starting record.`);
    paths[name] = path;
  }
  return paths;
};
