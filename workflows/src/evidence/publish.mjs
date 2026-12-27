// Evidence files on GitHub: committed as they were captured and approved, checked after the Git hooks, and pushed to a
// branch of their own. Only named files may be published. Git hooks run on a disposable copy.
import { createHash } from "node:crypto";
import { lstat, mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { wanted } from "../engine/executions.mjs";
import { publicStep } from "../engine/links.mjs";
import { discardCopy, workingCopy } from "../engine/scratch.mjs";
import { step, tryPromise } from "../engine/step.mjs";
import { git } from "../git/tree.mjs";
import { checkOrigin } from "../project/host.mjs";
import { ancestor } from "../runs/ownership.mjs";
import { validPair } from "./pair.mjs";

const S = Schema;
export const FILE_LIMIT = 500 * 1024;

export const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
export const original = (folder, file) => tryPromise(async () => {
  const path = join(folder, file);
  const info = await lstat(path);
  if (!info.isFile() || !info.size || await realpath(path) !== join(await realpath(folder), file))
    throw new Error(`Expected a nonempty evidence file under ${folder}: ${file}`);
  if (info.size > FILE_LIMIT)
    throw new Error(`${path} exceeds 500 KiB. Submit a smaller capture. Keep the original.`);
  return readFile(path);
});

// How the error begins when a hook or a setting of Git would put other files in the commit than the ones approved.
const CHANGED = "Git changed evidence";

export const Copy = S.Struct({ path: S.String, head: S.String });
// `project`: the repository the evidence is about. Its commits may have an author of its own.
export const commitEvidence = (runId, project, folder, hashes, branch) => Effect.gen(function* () {
  const path = yield* workingCopy(runId, "evidence");
  const files = Object.keys(hashes);
  const expected = new Set();
  return yield* Effect.catch(Effect.gen(function* () {
    yield* git(path, "init", "-q");
    const [, name, email] = /^(.*) <(.*)> \d+ [+-]\d+$/.exec(yield* git(project, "var", "GIT_COMMITTER_IDENT"));
    yield* git(path, "config", "user.name", name);
    yield* git(path, "config", "user.email", email);
    for (const file of files) {
      const bytes = yield* original(folder, file);
      if (digest(bytes) !== hashes[file]) return yield* Effect.fail(new Error(`The original changed after verification: ${file}`));
      const target = join(path, file);
      yield* tryPromise(async () => {
        await mkdir(dirname(target), { recursive: true });
        await writeFile(target, bytes, { flag: "wx" });
      });
      const hash = yield* git(path, "hash-object", "--no-filters", "--", file);
      expected.add(`100644 blob ${hash}\t${file}`);
    }
    yield* git(path, "--literal-pathspecs", "add", "--", ...files);
    yield* git(path, "commit", "-q", "-m", `test(${branch.startsWith("shots/") ? "comparison" : "qa"}): attach evidence for ${branch}`);
    const head = yield* git(path, "rev-parse", "HEAD");
    const tree = (yield* git(path, "ls-tree", "-rz", head)).split("\0").filter(Boolean);
    if (tree.length !== expected.size || tree.some((entry) => !expected.delete(entry)) ||
        (yield* git(path, "rev-list", "--parents", "-1", head)) !== head)
      return yield* Effect.fail(new Error(`${CHANGED} for ${branch}. Original preserved in ${folder}. Check the commit hooks and file format.`));
    return { path, head };
  }), (error) => Effect.andThen(discardCopy(runId, path), Effect.fail(error)));
});
export const publish = (run, root, { path, head }, branch) => Effect.gen(function* () {
  yield* wanted(run);
  yield* checkOrigin(run, root);
  const remote = yield* git(root, "remote", "get-url", "origin");
  yield* git(path, "push", "--no-follow-tags", "-q", remote, `${head}:refs/heads/${branch}`);
});

// An E2E repair may follow the reviewed product commit. Keep the exact comparison revisions.
// A commit the Git hooks refuse fails the same on every retry, and one whose files they change shows what nobody
// approved: the difference itself can be the spaces a hook cuts. Such a repository gets no comparison, and the caller
// reports the reason in `refused`.
export const publishComparisons = (run, branch, repos) => Effect.gen(function* () {
  const published = Object.create(null);
  const refused = [];
  const target = `shots/${branch}/${run}`;
  for (const { repo, path, head: accepted, comparison } of repos) {
    if (!comparison) continue;
    const { base, head, description, format, folder, before, after } = comparison;
    const copy = yield* step.try(`comparison-commit-${repo}`, { returns: Copy }, Effect.gen(function* () {
      if (!validPair(comparison) || !(yield* ancestor(path, head, accepted)))
        return yield* Effect.fail(new Error(`Comparison does not cover the accepted history of ${repo}`));
      return yield* commitEvidence(run, path, folder, { [`before.${format}`]: before, [`after.${format}`]: after }, target);
    }));
    if (copy.outcome === "failed") {
      const why = copy.reason.startsWith(CHANGED) ? "Comparison withheld, since a Git hook or setting changes its files" : "Comparison not committed";
      refused.push(`\`${repo}\`: ${publicStep(run, `comparison-commit-${repo}`, why)}`);
      continue;
    }
    yield* step(`comparison-push-${repo}`, { returns: S.Void }, publish(run, path, copy.value, target));
    published[repo] = { base, head, description, format, sha: copy.value.head };
  }
  return { published, refused };
});
