// A milestone's QA (program.mjs): the stand brought up from the program's worktrees, on the milestone's branch, by the
// root's `stack-up`; a session that checks on it, in pictures, that what a user sees is what the milestone's task
// asks; and, where it is not, the milestone built again by a new epic from where the one before ended.
import { tmpdir } from "node:os";
import { join } from "node:path";
import { abandon, comment, gh, madeBy, marker } from "./github.mjs";
import { Ran } from "./program-keys.mjs";
import { Stand, fill, git, onStand, scriptsOf, standOf } from "./shell.mjs";

const { step, agent } = T3;
const S = Schema;

const QA = { instanceId: "codex-coder", model: "gpt-6.1-terra", options: [{ id: "reasoningEffort", value: "medium" }] };
const SESSION_TIMEOUT = "1 hour";
const QUIET = "10 minutes";
const REWORKS = 2; // epics that build a milestone again after QA found what a user sees short of its task
// What the stack scripts keep of the server's environment.
const STACK_ENV = ["PATH", "HOME", "USER", "LOGNAME", "SHELL", "LANG", "LC_ALL", "TZ", "TMPDIR", "DOCKER_HOST", "XDG_RUNTIME_DIR"];
export const Checked = S.Struct({
  verdict: S.Literals(["pass", "fail"]),
  checks: S.Array(S.Struct({ expected: S.String, state: S.Literals(["pass", "fail"]), seen: S.String, shot: S.String })),
  report: S.String,
});

// QA's limit of time, after its prompt and not in it: a run on an older version of this file reads the newer prompt,
// and a value the prompt named that this file did not give would fail it.
const qaTime =
  `\n\n## Your time\n\nThis session ends ${SESSION_TIMEOUT} after its start, whatever it has done: a result not ` +
  "submitted by then is lost, and the run goes on without it.";

// The stand of a milestone's epic, from the worktrees it built in; null when the root has no `stack-up`. Read in the
// root's worktree, which is on the epic's branch until the milestone is merged or dropped: that branch may hold stack
// scripts the root's checkout does not. The stack gets a bare environment, not the server's: what it starts would
// carry the server's secrets, where a session that looks at a process finds them. A secret the system needs is the
// script's own to load.
const standOfEpic = (setup, epic) =>
  Effect.map(scriptsOf(setup.places.root), (scripts) => {
    const command = (script) => scripts.find((s) => s.name === script)?.command ?? null;
    if (command("stack-up") === null) return null;
    const id = epic.replace(/^epic\//, "");
    const env = {
      ...Object.fromEntries(STACK_ENV.filter((name) => name in process.env).map((name) => [name, process.env[name]])),
      EPIC_ID: id,
      EPIC_ROOT: setup.places.root,
      EPIC_EVIDENCE: join(tmpdir(), `epic-${id}`),
      ...Object.fromEntries(Object.keys(setup.repos).map((name) => [`EPIC_REPO_${name.toUpperCase().replace(/[^A-Z0-9]/g, "_")}`, setup.places[name]])),
    };
    return { cwd: setup.places.root, env, up: command("stack-up"), down: command("stack-down") };
  });
const ran = (stand, command) => Effect.map(onStand(stand, command), (r) => ({ code: r.code, tail: r.out.slice(-3000) }));

// The stand of the epic result `stored`, brought up and kept for `onEnd`, which stops it when the run is cancelled:
// `{ stand, up }`, both null when the root has no `stack-up`.
export const standUp = (c, stored, tag) =>
  Effect.gen(function* () {
    const stand = yield* step(`stack-${tag}`, { returns: S.NullOr(Stand) }, standOfEpic(c.setup, stored.branch));
    if (stand === null) return { stand: null, up: null };
    yield* step(`stand-${tag}`, { returns: S.Void }, Effect.asVoid(standOf(c.run.id).set(stand)));
    return { stand, up: yield* step(`stand-up-${tag}`, { returns: Ran }, ran(stand, stand.up)) };
  });
export const standDown = ({ stand, up }, tag) =>
  up && stand.down ? Effect.asVoid(step(`stand-down-${tag}`, { returns: Ran }, ran(stand, stand.down))) : Effect.void;

// The pictures of a run of QA on GitHub: its folder, a commit of its own on the branch `branch` of the root's remote,
// apart from the work. The address the files are under.
const publish = (root, folder, branch) =>
  Effect.gen(function* () {
    yield* git(folder, "init", "-q");
    yield* git(folder, "add", "-A");
    yield* git(folder, "commit", "-q", "-m", `QA pictures: ${branch}`);
    yield* git(folder, "push", "-q", yield* git(root, "remote", "get-url", "origin"), `HEAD:refs/heads/${branch}`);
    return `${yield* gh(root, "repo", "view", "--json", "url", "--jq", ".url")}/blob/${branch}/`;
  });
// A check as the owner reads it: with its picture shown where GitHub has it, else named in `folder`.
const checkLine = (c, at, folder) => {
  const shot = !c.shot ? "" : !at ? ` (\`${join(folder, c.shot)}\`)` : /\.(png|jpe?g|gif|webp)$/i.test(c.shot) ? `\n\n  ![${c.shot}](${at}${c.shot}?raw=true)` : ` ([${c.shot}](${at}${c.shot}))`;
  return `- ${c.state === "pass" ? "✅" : "❌"} ${c.expected}: ${c.seen}${shot}`;
};

// What becomes of a milestone whose epic passed and whose plan has `qa`, from the run's context `c`: QA on its stand,
// and while QA finds what a user sees short of the task, a new epic that builds the milestone again from the branch
// the one before ended on (`build`), REWORKS times at most. `{ built, stored, shown, seen, failed }`: the last epic and
// its result, its stand as QA left it (up for the owner; null when no QA ran), what every run of QA saw, and whether
// the last one found the task not done.
export const checkOf = (c, built, stored, build) =>
  Effect.gen(function* () {
    const { input, id, n, m, milestone, ticket, prompts } = c;
    const seen = [];
    for (let k = 0; ; k++) {
      const done = (shown, failed) => ({ built, stored, shown, seen: seen.join("\n\n"), failed });
      if (milestone.qa !== true || stored?.disposition !== "passed") return done(null, false);
      const tag = `${n}-${k + 1}`;
      const shown = yield* standUp(c, stored, tag);
      if (shown.stand === null) return done(shown, false);
      let failed = true;
      let text = `The stand did not start (\`${shown.stand.up}\` exited ${shown.up.code}):\n\n${shown.up.tail}`;
      if (shown.up.code === 0) {
        const folder = shown.stand.env.EPIC_EVIDENCE;
        const checked = yield* agent.try(`qa-${tag}`, {
          project: input.root,
          workspace: { type: "existing_worktree", worktreePath: shown.stand.cwd, branch: stored.branch },
          model: input.qa ?? QA,
          title: `${c.headline} · QA ${tag}`,
          timeout: SESSION_TIMEOUT,
          quiet: QUIET,
          returns: Checked,
          brief: fill(prompts.qa, { task: milestone.task, summary: stored.summary ?? "(none)", stack: shown.up.tail, evidence: folder, quiet: QUIET }) + qaTime,
        });
        // A QA that gave no result found nothing: the milestone goes on as its epic ended, and the issue says so.
        failed = checked.outcome === "done" && checked.value.verdict === "fail";
        if (checked.outcome === "failed") text = `QA gave no result: ${checked.reason}`;
        else {
          const at = c.issue ? yield* step.try(`gh-shots-${tag}`, { returns: S.String }, publish(input.root, folder, `qa/${id}/${m}-${k + 1}`)) : null;
          text =
            `${checked.value.report}\n\n${checked.value.checks.map((x) => checkLine(x, at?.outcome === "done" ? at.value : null, folder)).join("\n")}` +
            (at?.outcome === "failed" ? `\n\nThe pictures did not reach GitHub: ${at.reason}` : "");
        }
      }
      const verdict = failed ? "❌ what a user sees falls short of the task" : "✅ what a user sees is what the task asks";
      seen.push(`### QA ${k + 1}: ${verdict}\n\n${text}`);
      if (ticket)
        yield* step.try(`gh-qa-${tag}`, { returns: S.String }, comment(input.root, ticket, marker("program", id, m, `qa-${k + 1}`), `## QA ${k + 1} of milestone ${n}: ${verdict}\n\n${text}`));
      if (!failed || k === REWORKS) return done(shown, failed);
      // Built again: the stand goes, and so do the issues of the epic before, whose work the next one carries on.
      yield* standDown(shown, tag);
      if (ticket)
        yield* step.try(
          `gh-rework-${tag}`,
          { returns: S.Array(S.String) },
          abandon(
            input.root,
            ticket,
            marker("program", id, m, `rework-${k + 1}`),
            madeBy("epic", built.runId),
            `## Milestone ${n} is built again\n\nQA found what a user sees short of the task. A new epic carries on the ` +
              `work of \`${stored.branch}\`, on this issue; the issues of the epic before it are closed.`,
          ),
        );
      const task =
        `${milestone.task}\n\n## Built again\n\nAn epic built this milestone on \`${stored.branch}\`, and its loops passed, ` +
        `but QA on the running system found what a user sees short of the task above. This epic starts from that ` +
        `branch: build what is missing or wrong, keep what holds.\n\n### What was built\n\n${stored.summary ?? "(no summary)"}` +
        `\n\n### What QA found\n\n${text}`;
      ({ built, stored } = yield* build(`/qa${k + 1}`, task, stored.branch));
    }
  });
