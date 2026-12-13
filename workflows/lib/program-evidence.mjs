// Only the named evidence files may leave the stand. Git hooks run on a disposable copy.
import { createHash } from "node:crypto";
import { lstat, mkdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { workingCopy } from "./run-files.mjs";
import { git } from "./shell.mjs";

const S = Schema;
const limit = 500 * 1024;
const State = S.Literals(["pass", "fail", "blocked"]);
const Result = S.Struct({
  checks: S.Array(S.Struct({ id: S.String, expected: S.String, state: State, seen: S.String, shot: S.String, bytes: S.Number })),
  report: S.String,
});
export const qaResult = (scenarios, folder, online) => Result.check(S.makeFilter(({ checks }) => {
  if (checks.length !== scenarios.length || scenarios.some(({ id }) => checks.filter((c) => c.id === id).length !== 1))
    return "Return one check per planned id, including blocked actions.";
  if (checks.some((c) => !c.expected.trim() || !c.seen.trim())) return "Describe the expected result and observation or blocker.";
  if (online && checks.some((c) => c.bytes > limit)) return "Keep the original and submit a smaller capture of at most 500 KiB.";
  return checks.every((c) => (c.state === "blocked" && !c.shot && c.bytes === 0) ||
    (shotOf(c, folder) && Number.isSafeInteger(c.bytes) && c.bytes > 0)) ||
    `Name a file under ${folder} for each performed check. Only blocked checks may omit evidence.`;
}));

// The evidence file a check names, as its path under `folder`; null when it names none, or one outside the folder
// or of the folder's own git.
const shotOf = (c, folder) => {
  const file = c.shot.trim() ? relative(folder, resolve(folder, c.shot)) : "";
  return file && file !== ".." && !file.startsWith("../") && file.split("/").every((part) => !part.startsWith(".")) && !isAbsolute(file) ? file : null;
};
// A check as the owner and the next session read it: its evidence named in `folder`, for a session to open, and
// shown or linked where GitHub has it.
export const checkLine = (c, published, folder) => {
  const file = shotOf(c, folder);
  const at = file && published ? published + file.split("/").map(encodeURIComponent).join("/") : null;
  const shot = !file ? "" : ` (\`${join(folder, file)}\`)` + (!at ? "" : /\.(png|jpe?g|gif|webp)$/i.test(file) ? `\n\n  ![${file}](${at}?raw=true)` : ` ([${file}](${at}))`);
  return `- ${{ pass: "✅", fail: "❌", blocked: "⛔" }[c.state]} ${c.id} · ${c.expected}: ${c.seen}${shot}`;
};

const io = (body) => Effect.tryPromise({ try: body, catch: (cause) => cause });
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
const original = (folder, file, online) => io(async () => {
  const path = join(folder, file);
  const info = await lstat(path);
  if (!info.isFile() || !info.size || await realpath(path) !== join(await realpath(folder), file))
    throw new Error(`Expected a nonempty QA evidence file under ${folder}: ${file}`);
  if (online && info.size > limit)
    throw new Error(`${path} exceeds 500 KiB. Repeat QA with a smaller capture. Keep the original.`);
  return readFile(path);
});

export const Evidence = S.Record(S.String, S.String);
export const evidence = (folder, checks, online) => Effect.gen(function* () {
  const hashes = Object.create(null);
  for (const check of checks) {
    const file = shotOf(check, folder);
    if (!file && check.state === "blocked") continue;
    if (!file) return yield* Effect.fail(new Error(`Missing evidence for ${check.id}`));
    const bytes = yield* original(folder, file, online);
    if (bytes.length !== check.bytes) return yield* Effect.fail(new Error(`QA evidence size changed: ${file}`));
    hashes[file] = digest(bytes);
  }
  return hashes;
});

export const Copy = S.Struct({ path: S.String, head: S.String });
export const discard = (path) => io(() => rm(path, { force: true, recursive: true }));
export const commitEvidence = (runId, folder, hashes, branch) => Effect.gen(function* () {
  const path = yield* io(() => workingCopy(runId, "qa-publish-"));
  const files = Object.keys(hashes);
  const expected = new Set();
  return yield* Effect.catch(Effect.gen(function* () {
    yield* git(path, "init", "-q");
    for (const file of files) {
      const bytes = yield* original(folder, file, true);
      if (digest(bytes) !== hashes[file]) return yield* Effect.fail(new Error(`QA original changed: ${file}`));
      const target = join(path, file);
      yield* io(async () => {
        await mkdir(dirname(target), { recursive: true });
        await writeFile(target, bytes, { flag: "wx" });
      });
      const hash = yield* git(path, "hash-object", "--no-filters", "--", file);
      expected.add(`100644 blob ${hash}\t${file}`);
    }
    yield* git(path, "--literal-pathspecs", "add", "--", ...files);
    yield* git(path, "commit", "-q", "-m", `test(qa): attach evidence for ${branch}`);
    const head = yield* git(path, "rev-parse", "HEAD");
    const tree = (yield* git(path, "ls-tree", "-rz", head)).split("\0").filter(Boolean);
    if (tree.length !== expected.size || tree.some((entry) => !expected.delete(entry)) ||
        (yield* git(path, "rev-list", "--parents", "-1", head)) !== head)
      return yield* Effect.fail(new Error(`Git changed QA evidence for ${branch}. Original preserved in ${folder}. Repeat QA with a compatible capture.`));
    return { path, head };
  }), (error) => Effect.andThen(discard(path), Effect.fail(error)));
});
export const publish = (root, { path, head }, branch) => Effect.gen(function* () {
  const remote = yield* git(root, "remote", "get-url", "origin");
  yield* git(path, "push", "--no-follow-tags", "-q", remote, `${head}:refs/heads/${branch}`);
});
