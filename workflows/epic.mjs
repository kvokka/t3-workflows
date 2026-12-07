// epic: one feature built in several repositories at once, from the root repository that describes them.
//
//   scouts -> architect's plan, reviewed -> seams, reviewed -> a review loop per repository -> requests -> QA -> triage, and again
//
// - The root repository holds what its repositories share (the rules, the map of the system, its glossary) and `epic.json`,
//   which names them. The architect sees them from above: it gives each repository a state to reach and how that is
//   checked, never how to build it. The details are planned where the code is, by that repository's own loop.
// - The run is the hub and it is code: it waits for the loops at no cost in tokens, and the architect is a new, short
//   session at each point of decision (the plan, a QA report to take apart), fed from what the run gathered.
// - A seam is an interface between repositories. It is built before the loops start, by one session per side in turn:
//   the repository that serves it first, then each one that uses it against what the first committed, then the first
//   once more for what they lacked, and a reviewer reads all sides once. The loops then run in parallel on agreed,
//   committed code.
// - The plan is reviewed before anything is built: every reviewer of PLAN_REVIEWERS reads each draft, on two harnesses,
//   and the architect revises it, PLAN_REVIEWS times at most.
// - Every repository works in its own worktree on the branch `epic/<id>` (or in the folder `worktrees` names for it,
//   which a program keeps from milestone to milestone), each with its own agents (`epic.json` may
//   give a repository its own coder and reviewer, on another harness). A session changes only its repository and reads
//   the worktrees of the others.
// - What a repository needs from another while it works is a request on the epic's board (lib/requests.mjs): its loop
//   shows the board to every round, and after the loops the run starts again the loops that owe an answer or have one
//   to act on, until the board is settled.
// - QA is a cheap agent with a browser that reports what the running system shows for the criteria of the plan: the
//   script `stack-up` of the root's t3.json starts it from the worktrees, `stack-down` stops it. It tests nothing: the
//   acceptance tests of the repositories hold the behaviour, and the report is feedback for the architect and the
//   owner. When it shows a failure, or the stack or QA itself broke, the stack stays up and goes to the architect, who
//   finds the cause on it and sends each defect to the repository that owes it, in waves (the serving side first).
// - A start of the stack that fails is no run of QA.
// - Nothing is merged: the run leaves the branches, a summary for `thread`, and its result in the store.
// - A session that dies twice (lib/persist.mjs) is told on `issue` and to `watcher` (else `thread`), and so is one of a
//   loop, on its repository's issue.
// - With `issue`, an issue of the root repository, the epic shows on GitHub (lib/github.mjs): the plan as a comment
//   there, a sub-issue in each repository with a task (none when the root alone has one: the issue is its own), and
//   at the end the branches pushed, a pull request per repository and the list of them on the issue. A pull
//   request closes its repository's sub-issue, or the epic's issue when the root alone has a task; with several
//   repositories the epic's issue is the owner's to close. Without it nothing reaches GitHub.
// - The rules of the system are the root's (`docs/system/`, as the skill project-bootstrap lays it out) and reach every
//   session that builds, in its prompt: those for every task always, a topic only to the tasks the architect gives it
//   to, and the others as a list of when each applies.
//
// The prompts are in epic/, read at the start of each run; epic/README.md describes the whole design.
//
//   t3 workflow start epic --key <unique> --input '{"root":"/abs/root","thread":"<id>","task":"..."}'
//   t3 workflow start epic --key <unique> --input '{"root":"/abs/root","thread":"<id>","issue":"https://github.com/<org>/<root>/issues/<n>"}'
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { Issue, abandon, blockedBy, comment, madeBy, marker, question, readIssue, sign, subIssue } from "./lib/github.mjs";
import { Board, board } from "./lib/requests.mjs";
import { exec, fill, onStand, readPrompts, scriptsOf, signalParent, standOf } from "./lib/shell.mjs";
import { ARCHITECT, Config, Digest, LOOP, Payload, Place, QUIET, Ran, SCOUT, SCOUT_TIMEOUT, STACK_ENV, Stack } from "./lib/epic-schema.mjs";
import { configOf, worktreeOf } from "./lib/epic-repos.mjs";
import { listed, seamLines } from "./lib/epic-text.mjs";
import { finishOf } from "./lib/epic-finish.mjs";
import { planOf } from "./lib/epic-plan.mjs";
import { loopsOf } from "./lib/epic-loops.mjs";
import { seamsOf } from "./lib/epic-seams.mjs";
import { qaOf } from "./lib/epic-qa.mjs";

const { workflow, step, agent, ask, stop, title, subject } = T3;
const S = Schema;
// The result a run leaves; lib/program-keys.mjs keeps a copy of it, which names it as epic.mjs's.
export { EpicResult } from "./lib/epic-schema.mjs";

export default workflow(
  "epic",
  {
    version: 21,
    payload: Payload,
    asks: { owner: "Question of an epic" },
    // A cancelled run cleans up after itself: the loops are runs of their own, which T3 does not cancel with the epic;
    // the stand goes down; and the issue says how the run ended and closes the issues it made, the thread hears of it.
    onEnd: (input, end) =>
      Effect.gen(function* () {
        if (end.outcome === "cancelled") {
          for (const loop of yield* T3.runs({ workflow: LOOP, keyPrefix: `${end.id}/` }))
            if (loop.endedAt === null) yield* T3.cancel(loop.id, `the epic run ${end.id} was cancelled`);
          // The stand once: an `onEnd` that runs again finds it gone, and leaves alone the stand of a later epic in the
          // same folders (a program's).
          const stand = Option.getOrNull(yield* standOf(end.id).get);
          const down = stand?.down ? yield* onStand(stand, stand.down) : null;
          if (stand) yield* standOf(end.id).delete;
          const stood = (yield* T3.runs({ workflow: "epic" })).find((r) => r.id === end.id)?.title;
          const text =
            `## The epic \`${end.id.slice(0, 8)}\` was cancelled\n\n${end.reason ?? "No reason was given."}` +
            (stood ? ` It stood at: ${stood}.` : "") +
            `\n\nIts work stays on the branch \`epic/${end.id.slice(0, 8)}\` of each repository; nothing of it is merged. ` +
            (down ? (down.code === 0 ? "Its stand is stopped. " : `Its stand did not stop (\`${stand.down}\` exited ${down.code}):\n\n${down.out.slice(-2000)}\n\n`) : "") +
            "The issues it made for its repositories are closed.";
          yield* signalParent(input.parent, end);
          if (input.issue) yield* abandon(input.root, input.issue, marker("epic", end.id, "ended"), madeBy("epic", end.id), text);
          // Last: a send that fails fails the `onEnd`, which T3 shows, and its next try sends only this again.
          if (input.thread) {
            const sent = yield* exec("t3", ["thread", "send", input.thread, `${text}\n\nGive the owner this, in the language you speak with them; do nothing else.`], homedir());
            if (sent.code !== 0) return yield* Effect.fail(`the thread ${input.thread} was not told: ${sent.out.trim()}`);
          }
          return;
        }
        yield* signalParent(input.parent, end);
      }),
  },
  (input, run) =>
    Effect.gen(function* () {
      const id = run.id.slice(0, 8);
      const branch = `epic/${id}`;
      const cycles = input.cycles ?? 2;
      const read = input.issue ? yield* step.try("issue", { returns: Issue }, readIssue(input.root, input.issue)) : null;
      const issue = read?.outcome === "done" ? read.value.url : null;
      const task = input.task ?? (issue ? `${read.value.title}\n\n${read.value.body}` : "");
      const headline = task.trim().split("\n")[0].slice(0, 70);
      const architect = input.architect ?? ARCHITECT;
      const prompts = yield* step(
        "prompts",
        { returns: S.Record(S.String, S.String) },
        readPrompts(new URL("./epic/", import.meta.url), [
          "scout",
          "architect",
          "plan-review",
          "seam",
          "seam-review",
          "repo-task",
          "qa",
          "triage",
          "summary",
        ]),
      );
      if (input.thread) yield* subject({ threadId: input.thread });
      yield* title(`plan · ${headline}`);

      // What the run gathered, for the summary and the architect's later sessions. All of it is rebuilt on a replay
      // from the stored results of the steps.
      const log = [];
      const places = {}; // repository -> its worktree and base, the root as "root"
      const last = {}; // repository -> the last run of its loop
      const tickets = {}; // repository -> its sub-issue of `issue`; none when the root alone has a task
      let plan = null;
      let outline = ""; // the plan as the owner reads it
      const findings = {
        verdict: "", // what the last run of QA found
        cause: "", // what the architect found behind it
      };
      let stand = null; // the stack scripts and their environment, once QA can run
      let asked = 0; // the questions the run asked, to name them

      const finish = (disposition, outcome) =>
        finishOf(
          { input, run, id, branch, task, headline, issue, prompts, log, places, tickets, config, plan, stand, ...findings },
          disposition,
          outcome,
        );
      const end = (reason) => Effect.flatMap(finish("stopped", reason), () => stop(reason));
      // A question that stops the epic, put on its issue too: GitHub tells the owner of it.
      const owner = (what, text, choices) =>
        Effect.gen(function* () {
          const name = `owner-${++asked}`;
          const spec = { title: `${what} · ${headline}`, kind: "owner", data: { question: text }, choices };
          if (issue) yield* step.try(`gh-${name}`, { returns: S.String }, question(input.root, issue, run.id, name, spec));
          return yield* ask(name, spec);
        });

      const config = yield* step.try("config", { returns: Config }, configOf(input.root));
      if (config.outcome === "failed") return yield* end(config.reason);
      if (read?.outcome === "failed") return yield* end(`the issue ${input.issue} cannot be read: ${read.reason}`);
      if (!task.trim()) return yield* end("the run has no task: give `task`, or `issue` to take it from");
      const { repos } = config.value;
      const names = Object.keys(repos);
      const about = (list) => list.map((name) => `- \`${name}\`: ${repos[name].about}`).join("\n");

      // The root goes first: the architect may change what the repositories share, and they read it from this worktree.
      places.root = yield* step("worktree-root", { returns: Place }, worktreeOf(input.root, branch, input.base, input.worktrees?.root));
      const inRoot = { type: "existing_worktree", worktreePath: places.root.path, branch };
      const inRepo = (repo) => ({ type: "existing_worktree", worktreePath: places[repo].path, branch });
      // From a `base`, a checkout shows another state than the epic's (a program's milestones are on its branch): every
      // repository gets its worktree first, for its scout, its neighbours and the stack.
      if (input.base)
        for (const name of names)
          places[name] ??= yield* step(`worktree-${name}`, { returns: Place }, worktreeOf(repos[name].path, branch, input.base, input.worktrees?.[name]));

      // shortcut: every repository of epic.json is scouted; let the architect name the candidates first once a root
      // has more repositories than a feature touches.
      const digests = yield* Effect.all(
        names.map((name) =>
          agent.try(`scout-${name}`, {
            project: repos[name].path,
            ...(places[name] ? { workspace: inRepo(name) } : {}),
            model: input.scout ?? SCOUT,
            title: `${headline} · scout ${name}`,
            timeout: SCOUT_TIMEOUT,
            quiet: QUIET,
            returns: Digest,
            brief: fill(prompts.scout, { task, repo: name, about: repos[name].about, others: about(names.filter((n) => n !== name)), root: places.root.path, quiet: QUIET }),
          }),
        ),
        { concurrency: "unbounded" },
      );
      const scouted = names
        .map((name, i) =>
          digests[i].outcome === "done"
            ? `### \`${name}\`${digests[i].value.involved ? "" : " (its scout holds it is not involved)"}\n${digests[i].value.digest}`
            : `### \`${name}\`\n(no digest: ${digests[i].reason})`,
        )
        .join("\n\n");

      const planning = yield* planOf({ input, run, id, branch, task, headline, issue, architect, prompts, places, inRoot, names, about, scouted, owner, log });
      if (planning.stop) return yield* end(planning.stop);
      ({ plan, outline } = planning);

      const working = plan.repos.map((r) => r.repo);
      for (const repo of working)
        places[repo] ??= yield* step(`worktree-${repo}`, { returns: Place }, worktreeOf(repos[repo].path, branch, input.base, input.worktrees?.[repo]));
      const criteria = listed(plan.criteria);
      // The plan on GitHub: a comment on the epic's issue, and under it an issue in each repository with a task, blocked
      // by the issues of the repositories that serve it. A relation that GitHub refuses does not hold the work back.
      // When the root alone has a task, the epic's issue is that task's: the plan on it says all a sub-issue would.
      if (issue) {
        const alone = plan.repos.length === 1 && plan.repos[0].repo === "root";
        if (input.push !== false) yield* step.try("gh-status", { returns: S.String }, sign(input.root, issue, { status: "In progress" }));
        yield* step(
          "gh-plan",
          { returns: S.String },
          comment(input.root, issue, marker("epic", run.id, "plan"), `The plan of the epic \`${id}\`.\n\n${outline}`),
        );
        for (const r of alone ? [] : plan.repos) {
          tickets[r.repo] = yield* step(
            `gh-issue-${r.repo}`,
            { returns: S.String },
            subIssue(
              repos[r.repo].path,
              issue,
              marker("epic", run.id, r.repo),
              `${r.repo}: ${plan.title}`, // the repository first: a long title is cut at its end
              `${r.task}\n\n**Done when:** ${r.done}\n\n**Seams:**\n` +
                `${seamLines(plan.seams.filter((s) => s.provider === r.repo || s.consumers.includes(r.repo)))}\n\n` +
                `The part of \`${r.repo}\` in ${issue}, built by the epic \`${id}\` on the branch \`${branch}\`.`,
            ),
          );
          yield* step.try(`gh-sign-${r.repo}`, { returns: S.String }, sign(repos[r.repo].path, tickets[r.repo], { type: "Task", status: "In progress" }));
        }
        for (const repo of alone ? [] : working) {
          const serving = [...new Set(plan.seams.filter((s) => s.consumers.includes(repo) && s.provider !== repo).map((s) => tickets[s.provider]))];
          if (serving.length > 0)
            yield* step.try(`gh-blocked-${repo}`, { returns: S.Number }, blockedBy(repos[repo].path, tickets[repo], serving));
        }
      }
      const neighbours = (repo) =>
        (repo === "root" ? [] : [`- the root (what the repositories share): \`${places.root.path}\``])
          .concat(
            names
              .filter((name) => name !== repo && name !== "root")
              .map((name) => `- \`${name}\` (${repos[name].about}): \`${places[name]?.path ?? repos[name].path}\`${working.includes(name) ? "" : ", not part of this epic"}`),
          )
          .join("\n");

      const evidence = join(tmpdir(), `epic-${id}`);
      // The stack gets a bare environment, not the server's: what it starts would carry the server's secrets, where a
      // QA session that looks at a process finds them. A secret the system needs is the script's own to load.
      const env = {
        ...Object.fromEntries(STACK_ENV.filter((name) => name in process.env).map((name) => [name, process.env[name]])),
        EPIC_ID: id,
        EPIC_ROOT: places.root.path,
        EPIC_EVIDENCE: evidence,
        ...Object.fromEntries(
          names.map((name) => [`EPIC_REPO_${name.toUpperCase().replace(/[^A-Z0-9]/g, "_")}`, places[name]?.path ?? repos[name].path]),
        ),
      };
      const stack = (name, command) =>
        step(
          name,
          { returns: Ran },
          Effect.map(onStand({ cwd: places.root.path, env }, command), (r) => ({ code: r.code, tail: r.out.slice(-6000) })),
        );
      // Read in the root's worktree: the epic's branch may hold stack scripts that the root's checkout does not.
      const stackOf = (name) =>
        step(
          name,
          { returns: Stack },
          Effect.map(scriptsOf(places.root.path), (scripts) => {
            const command = (script) => scripts.find((s) => s.name === script)?.command ?? null;
            return { up: command("stack-up"), down: command("stack-down") };
          }),
        );

      const { rulesFor, wave, settle, reconcile } = yield* loopsOf({ input, run, id, branch, issue, headline, plan, repos, places, last, tickets, working, owner, log });

      const seams = yield* seamsOf({ input, task, headline, branch, plan, repos, places, inRepo, criteria, neighbours, rulesFor, prompts, log });
      const seamText = (repo) =>
        seams
          .filter((s) => s.provider === repo || s.consumers.includes(repo))
          .map(
            (s) =>
              `### \`${s.provider}\` serves ${s.consumers.map((c) => `\`${c}\``).join(", ")}\n${s.need}\n\nAs built: ${s.summary}\n\n` +
              `The files of the seam, in the worktree of \`${s.provider}\`:\n${s.files.map((f) => `- \`${f}\``).join("\n")}` +
              (s.gaps.length > 0 ? `\n\nWhat the users lacked at first, given to \`${s.provider}\` since:\n${s.gaps.map((g) => `- ${g}`).join("\n")}` : ""),
          )
          .join("\n\n") || "(none: this repository shares no interface in this epic)";
      if (seams.length > 0) log.push(`# The seams\n\n${working.map((repo) => `## Seen from \`${repo}\`\n\n${seamText(repo)}`).join("\n\n")}`);

      const failed = yield* wave(
        "build",
        Object.fromEntries(
          plan.repos.map((r) => [
            r.repo,
            fill(prompts["repo-task"], {
              title: plan.title,
              task,
              criteria,
              repo: r.repo,
              own: r.task,
              done: r.done,
              seams: seamText(r.repo),
              neighbours: neighbours(r.repo),
            }),
          ]),
        ),
        input.rounds,
      );
      if (!(yield* settle("build", failed))) return yield* end("the owner ended the run after the loops");
      yield* reconcile("build");

      const stray = (yield* step("board-end", { returns: Board }, board(id))).filter((q) => !q.answer);
      if (stray.length > 0)
        log.push(`# Requests left without an answer\n\n${stray.map((q) => `- \`${q.from}\` to \`${q.to}\`: ${q.need} (${q.why})`).join("\n")}`);

      const { up, down } = yield* stackOf("stack");
      if (up === null) {
        const open = working.filter((repo) => !["passed", "accepted"].includes(last[repo].result?.disposition));
        return yield* finish(
          open.length === 0 ? "passed" : "failed",
          open.length === 0
            ? "the loops passed; no QA: the root's t3.json has no script named stack-up"
            : `the loops of ${open.join(", ")} did not pass; no QA: the root's t3.json has no script named stack-up`,
        );
      }
      stand = { cwd: places.root.path, env, up, down };
      // Kept for `onEnd`: a run cancelled while the stand may be up stops it.
      yield* step("stand", { returns: S.Void }, Effect.asVoid(standOf(run.id).set(stand)));

      return yield* qaOf({ input, task, headline, architect, prompts, cycles, criteria, evidence, inRoot, repos, places, last, working, up, down, stack, wave, reconcile, finish, findings, log });
    }),
);
