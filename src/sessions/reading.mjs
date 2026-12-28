// A session that only reads, such as a review. It works in a copy of the commit it is about, never in the checkout. Its
// client refuses every tool that could change something (`reading-rules.mjs`), also to its helpers.
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { readingCopy } from "../engine/files.mjs";
import { copyRecord } from "../engine/scratch.mjs";
import { step, tryPromise } from "../engine/step.mjs";
import { regularPath } from "../git/read.mjs";
import { commonOf } from "../git/registry.mjs";
import { detach, dropDetached, newMark } from "../git/snapshot.mjs";
import { checkReader, hookCommand } from "../project/reader.mjs";

// The mode of T3 under the hook. Claude would ask a person for whatever the hook leaves open, so a hook that fails to load
// lets nothing through. In that mode Codex could not read either where its sandbox does not work, such as in a container.
export const MODES = { claude: "approval-required", codex: "full-access" };

// Claude Code reads the settings of the folder it works in. Codex takes hooks only from the person who runs it
// (`checkReader`), and the hook knows the copy by its path.
const SETTINGS = ".claude/settings.local.json";
const settings = JSON.stringify({
  hooks: { PreToolUse: [{ matcher: "*", hooks: [{ type: "command", command: `${hookCommand} --always`, timeout: 60 }] }] },
});
const prepare = {
  claude: async (_instance, path) => {
    await regularPath(path, SETTINGS, undefined, "A review with Claude Code");
    await mkdir(dirname(join(path, SETTINGS)), { recursive: true });
    await writeFile(join(path, SETTINGS), settings);
  },
  codex: (instance, path) => checkReader("codex", instance, path),
};

// What the session has to know of it, at the start of its brief.
export const readingNote = ({ commit }) =>
  `You work in a copy of the commit \`${commit}\`, which goes away after this session. Your client lets through what reads: ` +
  "its own reading tools and plain commands such as `git diff`, `cat` and `rg`, without variables, substitutions or " +
  "redirections. It refuses everything else, also to your helpers. Read other folders this brief names where they are. " +
  `The file \`${SETTINGS}\` in the copy belongs to the workflow.\n\n`;

// The copy of `reads`, `{ repo, commit }`, for the session `name` of the run on `instance`.
export const openCopy = (runId, name, { client, instance }, { repo, commit }) => step(`${name}/copy`, { returns: Schema.String }, Effect.gen(function* () {
  // A retry goes on with the mark of the attempt before, whose copy it has to know.
  const record = copyRecord(runId, name);
  const copy = Option.getOrNull(yield* record.get)?.copy ?? { common: yield* tryPromise(() => commonOf(repo)), mark: newMark() };
  yield* record.set({ copy });
  return yield* tryPromise(async () => {
    const path = await detach(repo, commit, { path: readingCopy(runId, name), ...copy });
    await prepare[client](instance, path);
    return path;
  });
}));
// A copy whose session gave no result stays for the next word in its thread. The end of the run removes those left.
export const closeCopy = (runId, name) => step(`${name}/copy-gone`, { returns: Schema.Void }, Effect.gen(function* () {
  const record = copyRecord(runId, name);
  const made = Option.getOrNull(yield* record.get);
  if (!made) return;
  yield* tryPromise(() => dropDetached({ path: readingCopy(runId, name), ...made.copy }));
  yield* record.delete;
}));
