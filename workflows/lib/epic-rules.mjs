// The rules of the system that reach the sessions of an epic: the root's `engineering/system/`, as the skill project-bootstrap
// lays it out.
import { createHash } from "node:crypto";
import { OVERVIEW, checkedSystem, systemIn } from "./project.mjs";
import { READ_RETRY, step } from "./step.mjs";
import { bullets, publicStep, tree } from "./shell.mjs";

const S = Schema;

const SystemRules = S.Struct({
  always: S.Array(S.Struct({ file: S.String, text: S.String })),
  topics: S.Array(S.Struct({ name: S.String, file: S.String, when: S.String, text: S.String })),
});
export const rulesOf = (root) => Effect.tryPromise({ try: () => systemIn(root), catch: (cause) => cause });

export const rootAt = (path, branch, expected) => Effect.gen(function* () {
  const { branch: on, head, dirty } = yield* tree(path);
  if (on !== branch || dirty || (expected && head !== expected))
    return yield* Effect.fail(new Error(`Expected a clean ${branch} in ${path}${expected ? " at " + expected : ""}, found ${on} at ${head} with ${dirty} uncommitted paths`));
  return head;
});
export const Snapshot = S.Struct({ head: S.String, rules: SystemRules });
export const snapshotOf = (path, branch, expected) => Effect.gen(function* () {
  const head = yield* rootAt(path, branch, expected);
  const rules = yield* Effect.tryPromise({ try: () => checkedSystem(path, head), catch: (cause) => cause });
  yield* rootAt(path, branch, head);
  return { head, rules };
});

export const CHANGED_RULES = "Shared rules changed after plan approval. Start a new epic to review the plan and work under the new rules.";

// Even topics shown only by their When line bind the work. Only the overview is informational.
export const rulesStamp = ({ always, topics }) => {
  const files = [...always.filter((r) => r.file !== OVERVIEW), ...topics];
  return createHash("sha256").update(JSON.stringify(files.map(({ file, text }) => [file, text]))).digest("hex");
};

// The epic has its plan snapshot. After a stand repair the program has the commits
// against which each member was reviewed, possibly from different builds.
export const ruleFailures = (run, name, root, branch, approved) => Effect.gen(function* () {
  const checked = yield* step.try(name, { returns: S.Boolean, retry: READ_RETRY }, Effect.gen(function* () {
    const current = rulesStamp((yield* snapshotOf(root.worktree, branch, root.head)).rules);
    for (const { head, rules } of approved) {
      const previous = rules ?? (yield* Effect.tryPromise({ try: () => systemIn(root.worktree, head), catch: (cause) => cause }));
      if (current !== rulesStamp(previous)) return false;
    }
    return true;
  }));
  if (checked.outcome === "failed") return [publicStep(run.id, name, "Cannot verify the shared rules")];
  return checked.value ? [] : [CHANGED_RULES];
});

// The topics alone, for the plan, which names them and reads none of the text.
export const Topics = S.Array(S.Struct({ name: S.String, file: S.String, when: S.String }));
export const topicsOf = (root) => Effect.map(rulesOf(root), (r) => r.topics.map(({ name, file, when }) => ({ name, file, when })));
export const topicLines = (topics) => bullets(topics.map((t) => `\`${t.name}\` (\`${t.file}\`): ${t.when}`));
// What a session is told of the rules: the text of those it is given, and when each of the others applies.
export const rulesText = (rules, given, root, head) => {
  const rest = rules.topics.filter((t) => !given.includes(t.name));
  return (
    [
      ...[...rules.always, ...rules.topics.filter((t) => given.includes(t.name))].map(
        (r) => `<rules file="${r.file}">\n${r.text.trim()}\n</rules>`,
      ),
      rest.length > 0 &&
        `Read any applicable topic before work with \`git -C "${root}" show ${head}:<file>\`.\n${topicLines(rest)}`,
    ]
      .filter(Boolean)
      .join("\n\n") || "(none: the root of the system keeps no shared rules)"
  );
};

export const manualChecks = (root, head) =>
  `A writer running shared checks or committing manually must clone \`${root}\` with \`git clone --shared --no-checkout\` ` +
  `into a private temporary directory. Check out \`${head}\` detached there. Export EPIC_ROOT as that directory ` +
  `and EPIC_ROOT_SHA=${head}. Verify its clean HEAD matches before use and remove the clone afterwards.`;
