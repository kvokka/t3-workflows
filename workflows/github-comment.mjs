// github-comment: a command of a trusted person, written as a comment on a GitHub issue. `/t3 program` and `/t3 epic`
// start the workflow of that name on the issue, `/t3 stop` and `/t3 stop!` end what runs there, `/t3 resume` goes on with
// it. No model reads a comment.
//
// GitHub calls its hook. The commands and how a repository is connected: docs/commands.md.
import { commandOf, Comment, epicOutcome, readAsked, readComment, refusalOf, requestRefusal } from "./src/commands/commands.mjs";
import { begunBy, endEpics, runTree, stashedBy, Stuck, stuckOf, wake } from "./src/commands/resume.mjs";
import { Admission, admit, current, dispatch, finishCommand, pendingStart, Started, unlessStopped } from "./src/commands/start.mjs";
import { plainKey } from "./src/engine/keys.mjs";
import { READ_RETRY, step, tryPromise } from "./src/engine/step.mjs";
import { versions } from "./src/engine/versions.mjs";
import { configOf } from "./src/epic/config.mjs";
import { Begun, EpicInput, joined } from "./src/epic/schema.mjs";
import { comment, isCommand, markRead } from "./src/github/comments.mjs";
import { marker, originOf } from "./src/github/gh.mjs";
import { closedNow, closeTasks, readRequest, Request, untrusted } from "./src/github/issues.mjs";
import { recordRestart, restore, sizeAdvice, tooLarge } from "./src/github/saved-input.mjs";
import { trustedIn } from "./src/github/trust.mjs";
import { reporters } from "./src/program/issue.mjs";
import { MILESTONE_KEY, ProgramInput } from "./src/program/keys.mjs";
import { afterResume, includeSuccessors, inTime, programRuns, setStop, stopNow } from "./src/program/stop.mjs";
import { goalFile } from "./src/project/goal.mjs";
import { checkPrograms } from "./src/project/programs.mjs";
import { release } from "./src/runs/ownership.mjs";
import { invalidLimits } from "./src/runs/results.mjs";
import { EPIC, findRun, LOOP, PROGRAM, starterOf } from "./src/runs/runs.mjs";
import { ROLES_OF } from "./src/settings/roles.mjs";
import { chosenIn, forgetSettings, settingsOf } from "./src/settings/run.mjs";

const { workflow, webhook, WebhookRequest, skip, stop, title, subject } = T3;
const S = Schema;

const SHUT = "This issue is closed. Open it again, then write the command again.";
const USAGE =
  "The commands, each a comment of its own: `/t3 program`, `/t3 epic`, `/t3 stop` (a program ends after its milestone), `/t3 stop!` (what runs is cut off now), `/t3 resume` (what stopped or failed goes on).";

// What the issue's comments and body say was started on it: a program by its id, else an epic or a review loop by its
// run's. `part`: the issue is of a milestone of the program, or of a repository of the epic. `live`: its runs that have
// not ended. `epics` and `outcome`: `readAsked`. `taken`: the program with this id on this T3 reports elsewhere.
const Target = {
  found: S.NullOr(S.Struct({ workflow: S.String, id: S.String, part: S.Boolean, started: S.optional(S.String) })),
  live: S.Array(S.String),
  chains: S.optional(S.Array(S.String)),
};
const Asked = S.Struct({
  ...Target,
  saved: S.NullOr(S.String),
  epics: S.Array(S.String),
  outcome: S.NullOr(S.String),
  taken: S.optional(S.Boolean),
});
const askedOf = (project, url, stop, identity) =>
  Effect.gen(function* () {
    const { boundary, ...asked } = yield* readAsked(project, url, yield* trustedIn(project), stop, identity);
    const { found } = asked;
    if (!found) return { ...asked, live: [] };
    const run = found.workflow === PROGRAM ? null : yield* findRun({ workflow: found.workflow }, (r) => r.id === found.id);
    // An epic that a program started builds a milestone, and the command is for that program. Its key names the program and
    // proves nothing by itself: a person can give an epic of their own any key.
    const key = found.workflow === EPIC && run && (yield* starterOf(run)) ? plainKey(run.key) : "";
    const of = MILESTONE_KEY.test(key) ? { workflow: PROGRAM, id: key.split("/")[0], part: true } : found;
    if (of.workflow === EPIC && !found.part) asked.outcome = yield* epicOutcome(found.id, run, asked.outcome);
    const live = run?.endedAt === null && inTime(run, boundary);
    if (of.workflow !== PROGRAM && !(live && found.part)) return { ...asked, found, live: live ? [run.id] : [] };
    const at = yield* reporters(project, of.id, url);
    // An epic made the issue for one of its repositories, and somebody can have detached it since.
    if (of.workflow !== PROGRAM) return { ...asked, found, live: (yield* at.here(run.id)) ? [run.id] : [] };
    return { ...asked, found: of, ...(yield* programRuns(of, boundary, at)), ...(at.own === false && { taken: true }) };
  });

// What of a run's input is the owner's, to save and to change.
const OWN = { [PROGRAM]: ProgramInput, [EPIC]: EpicInput };

export default workflow(
  "github-comment",
  {
    version: versions["github-comment"],
    payload: WebhookRequest,
    onEnd: (_, end) => Effect.gen(function* () {
      yield* release(end.id);
      yield* stashedBy(end.id).delete;
      yield* finishCommand(end);
      yield* forgetSettings(end.id);
    }),
    // One run per comment, however often GitHub sends it.
    triggers: [
      webhook("github", {
        key: ({ body }) => {
          const sent = JSON.parse(body);
          return sent.action === "created" && sent.comment ? `comment-${sent.comment.id}` : undefined;
        },
      }),
    ],
    concurrency: 1,
  },
  (request, run) =>
    Effect.gen(function* () {
      const sent = JSON.parse(request.body);
      if (
        request.headers["x-github-event"] !== "issue_comment" ||
        sent.action !== "created" ||
        !Number.isSafeInteger(sent.comment?.id) ||
        !isCommand(String(sent.comment.body))
      )
        return yield* skip("no command");
      const settings = yield* settingsOf({}, run, []);
      const { identity, repositories } = settings.commands;
      const repo = String(sent.repository?.full_name);
      const project = repositories[repo.toLowerCase()];
      if (!project) return yield* skip("commands.repositories of the settings names no checkout for this repository");
      // Whose words count, what runs and where the reply goes all follow from the checkout. It has to be one of the
      // repository the comment is in, at each step: a pause can outlast the checkout.
      const theirs = Effect.map(originOf(project), ({ name }) => name.toLowerCase() === repo.toLowerCase());
      if (!(yield* step("checkout", { returns: S.Boolean, retry: READ_RETRY }, theirs)))
        return yield* skip(`the checkout commands.repositories names for ${repo} belongs to another repository`);
      const bound = (action) => Effect.flatMap(theirs, (yes) => yes ? action
        : Effect.fail(new Error(`${project} is no checkout of ${repo} any more. Restore it, then run t3 workflow resume ${run.id}`)));
      const at = Object.assign((name, options, action) => step(name, options, bound(action)),
        { try: (name, options, action) => step.try(name, options, bound(action)) });
      // The request only says where to look: who wrote what is GitHub's word, so a request made up by someone who has
      // the hook's address starts nothing.
      const said = yield* at("comment", { returns: S.NullOr(Comment), retry: READ_RETRY }, readComment(project, repo, sent.comment.id));
      if (!said) return yield* skip("the comment was deleted");
      const known = yield* at("trusted", { returns: S.Boolean, retry: READ_RETRY }, Effect.map(trustedIn(project), (trusted) => trusted(said.login)));
      if (!known || !isCommand(said.body) || !said.issue) return yield* skip("no command of a trusted user on an issue");

      const { command, changes } = commandOf(said.body);
      const stopping = command === "stop" || command === "stop!";
      // A key that cannot sign would stop the reply, after the command had taken its issue. What a person wants stopped
      // stops all the same, and only the answer is missing.
      const host = yield* step.try("host", { returns: S.String, retry: READ_RETRY },
        tryPromise(async () => (await checkPrograms({ github: true, identity })).join(", ")));
      const mute = host.outcome === "failed" ? host.reason : null;
      if (mute && !stopping) return yield* stop(`Nothing done for ${said.url}. ${mute}`);
      yield* title(`${changes ? "/t3 resume" : said.body.trim().slice(0, 40)} · ${said.issue}`);
      yield* subject(said.issue);
      // What speaks against an act at that moment, null for nothing: the command no longer stands (`ended`), or the issue no
      // longer makes the request that the act is for (`told`). `request`: `{ text }` as it was read, or `{ writers }` for a run
      // that goes on with a text on GitHub.
      // `target`: what the command acts on, as `Target`. Somebody can have detached the issue from it since.
      // `starts`: a run, which has no work on a closed issue.
      const against = (request, target, starts) => Effect.gen(function* () {
        const ended = yield* refusalOf(project, repo, said);
        if (ended) return { ended };
        if (starts && (yield* Effect.orElseSucceed(closedNow(project, said.issue), () => false))) return { told: SHUT };
        const told = request ? yield* requestRefusal(project, said.issue, request) : target && (yield* detached(target));
        return told ? { told } : null;
      });
      // A run that the issue itself names as started there needs no issue above it.
      const detached = ({ found, live }) => found.started ? Effect.succeed(null) : Effect.gen(function* () {
        const { elsewhere } = yield* reporters(project, found.id, said.issue);
        for (const id of live) if (yield* elsewhere(id))
          return `Somebody detached this issue from the ${found.workflow} \`${found.id}\` after the command was read, so the command has no effect there.`;
        return null;
      });
      // What a command does, it does as it was read and for people the project trusts at that moment, a word on GitHub
      // included. After a no it ends, which frees the issue for the next command. `advice`: what the writer can do about the
      // request.
      const act = (name, returns, action, { request, target, advice, starts } = {}) => Effect.gen(function* () {
        const done = yield* at(name, { returns: S.Struct({ ended: S.optional(S.String), told: S.optional(S.String), value: S.optional(returns) }) },
          Effect.flatMap(against(request, target, starts), (no) => no ? Effect.succeed(no) : Effect.map(action, (value) => ({ value }))));
        return done.ended ?? done.told ? yield* refused(done, advice, `${name}/reply`) : done.value;
      });
      // The end after a no. Whoever reads the issue learns of what the command has done before, also when its writer lost the
      // trust (`took`, a sentence that no reply has told yet).
      let took = "";
      let began = false; // the new run, which its own reply tells
      const refused = ({ ended, told }, advice, name) => Effect.gen(function* () {
        // A step can have made some before it had to wait.
        const stashes = began ? 0 : yield* at(`${name}/stashes`, { returns: S.Number, retry: READ_RETRY }, Effect.map(stashedBy(run.id).get, (row) => Option.getOrNull(row)?.length ?? 0));
        if (stashes) took = [took, "What nobody had committed in its worktrees is in the stashes `left on <branch>` there."].filter(Boolean).join(" ");
        if (told) yield* (took ? report : answer)([told, !began && "Nothing started.", took, advice].filter(Boolean).join(" "), name);
        else if (took) yield* report(`${took} The command no longer stands, and nothing else of it happened.`, name);
        return yield* stop(ended ?? told);
      });
      const posted = (text) => comment(run.id, project, said.issue, marker("command", run.id), text);
      const muted = (text) => stop(`${text} The issue got no answer: ${mute}`);
      // An answer to the command, and the report of what it did or ended. A person can lose the trust in between. The report
      // goes out all the same.
      const answer = (text, name = "reply") => mute ? muted(text) : act(name, S.String, posted(text));
      const report = (text, name = "reply") => mute ? muted(text) : at(name, { returns: S.String }, posted(text));
      yield* act("seen", S.Number, markRead(project, [{ id: said.node, digest: said.digest }]));
      if (!command) return yield* answer(USAGE);

      const going = command === "resume";
      // The run would end at once, and a later command would take that one for the last start here.
      const shut = () => Effect.map(at.try("open", { returns: S.Boolean, retry: READ_RETRY }, closedNow(project, said.issue)), ({ value }) => value === true);
      const superseded = () => skip("superseded by another command on this issue or program");
      const apply = (name, action, target, starts) => act(name, S.NullOr(S.Boolean), current(said, action), { target, starts });
      const admission = yield* act("reserve", Admission, admit(said, run.id, `github/${said.node}`, command));
      if (!admission) return yield* superseded();
      const { busy, held, key } = admission;
      if (busy && !going) return yield* answer(busy);
      const prevent = command === "stop!" && held?.owner;
      if (prevent) took = "Stopped the pending command on this issue.";
      // Once tied to a dispatch, a retry must never follow a newer marker on the issue.
      const pending = held?.workflow ? yield* at("target", { returns: S.NullOr(S.Struct(Target)), retry: READ_RETRY }, pendingStart(held)) : null;
      if (prevent && held.workflow && !pending) return yield* report("Stopped the pending command on this issue.");
      if (busy && !pending) return yield* answer(busy);
      // A reservation survives rejected duplicates. Without one, recheck the
      // order inside the retried read, even when admission is in the journal.
      // Without its key this server counts what its own store knows.
      const readIssue = askedOf(project, said.issue, stopping ? said : null, mute ? null : identity);
      const asked = pending ?? (yield* at("issue", { returns: S.NullOr(Asked), retry: READ_RETRY },
        stopping ? current(said, readIssue) : unlessStopped(run.id, key, readIssue)));
      if (!asked) return yield* (prevent ? report("Stopped the pending command on this issue.") : superseded());
      const { saved, found, live, chains, epics, outcome, taken } = asked;
      const ofProgram = found?.workflow === PROGRAM;
      const target = found && { found, live };
      if (stopping) {
        if (live.length === 0) return yield* (prevent ? report("Stopped the pending command on this issue.") : answer("Nothing runs on this issue."));
        if (command === "stop!") {
          // Once identified, the chain and its successors stay stopped even
          // if a duplicate start arrives during cancellation.
          if (ofProgram) {
            if (!(yield* act("stop", S.Boolean, stopNow(chains, said, current(said, Effect.succeed(true))), { target }))) return yield* superseded();
            took = `The program \`${found.id}\` starts no other milestone. Write \`/t3 stop!\` again to cut off what still runs.`;
          }
          // The cancelled run tells its issue itself (`onEnd`). The stop of a program stands by now, whatever command came later.
          const cut = Effect.gen(function* () {
            const targets = ofProgram ? yield* includeSuccessors(found.id, chains, live) : live;
            for (const id of yield* runTree(targets)) yield* T3.cancel(id, `The owner stopped it: ${said.url}`);
            return true;
          });
          if (!(yield* (ofProgram ? act("cancel", S.Boolean, cut, { target }) : apply("cancel", cut, target)))) return yield* superseded();
          return;
        }
        if (!ofProgram) return yield* answer(`The ${found.workflow} \`${live[0]}\` starts nothing after it: it goes on to its end. \`/t3 stop!\` cuts it off now.`);
        if (!(yield* apply("stop", setStop(chains, said, true), target))) return yield* superseded();
        return yield* report(`The program \`${found.id}\` ends once its milestone is merged or dropped. \`/t3 stop!\` cuts it off now, \`/t3 resume\` lets it go on.`);
      }

      const elsewhere = `This issue belongs to the ${found?.workflow} \`${found?.id}\`: \`/t3 resume\` on its own issue goes on with it.`;
      let input = {};
      let wish; // the request of the issue, when it gives the run its task (`against`)
      let advice = "";
      if (going) {
        if (!found) return yield* answer("Nothing this T3 can vouch for was started on this issue: `/t3 program` or `/t3 epic` starts it. What another T3 started counts once the settings name the SSH key it signed with.");
        if (taken && !live.length) return yield* answer(`The program \`${found.id}\` of this T3 reports to an issue that is neither this one nor a parent of it. Nothing started. See \`t3 workflow store list program/${found.id}/issue\`.`);
        // Nobody has to open a part again whose work is over.
        if (yield* shut()) return yield* answer(found.part ? elsewhere : `${SHUT} Nothing started.`);
        const stuck = yield* at("stuck", { returns: Stuck, retry: READ_RETRY }, stuckOf(live));
        // A run T3 has no version of never goes on: a new one takes its place.
        if (live.length > 0 && !stuck.retired) {
          let goesOn = "";
          if (changes) return yield* answer("Settings can change only for a new run. Use `/t3 resume` alone to continue this one.");
          if (ofProgram) {
            if (!(yield* apply("no-stop", setStop(chains, said, false), target, true))) return yield* superseded();
            took = goesOn = `The program \`${found.id}\` goes on after its milestone.`;
          }
          if (stuck.paused.length === 0)
            return yield* (ofProgram ? report : answer)(`The ${found.workflow} \`${found.id}\` is under way and no step of it failed${ofProgram ? ": it goes on after its milestone" : ""}. When it waits for an answer, the question is in T3.`);
          const resumed = [], changed = [];
          for (const pause of stuck.paused) {
            const woke = yield* apply(`wake-${pause.id}`, ofProgram ? afterResume(chains, said.id, wake(pause)) : wake(pause), target, true);
            if (woke === null) return yield* superseded();
            (woke ? resumed : changed).push(`\`t3 workflow show ${pause.id}\``);
            if (woke) took = `${goesOn} ▶️ The step that failed runs again: ${resumed.join(", ")} says which.`.trim();
          }
          return yield* (ofProgram || resumed.length ? report : answer)([
            resumed.length && `▶️ The step that failed runs again: ${resumed.join(", ")} says which.`,
            changed.length && `The pause changed. Check ${changed.join(", ")} before sending a new \`/t3 resume\`.`,
          ].filter(Boolean).join("\n\n"));
        }
        // Waking an accepted run needs no reservation. Replacing it always does.
        if (busy) return yield* answer(busy);
        if (found.part) return yield* answer(elsewhere);
        if (found.workflow === LOOP) return yield* answer(`A review loop goes on from T3: a new run with \`"continue": "${found.id}"\`.`);
        if (outcome === "conflict")
          return yield* answer(`Conflicting final records for epic \`${found.id}\`. Check \`t3 workflow show ${found.id}\` and the final comments on ${said.issue}. No replacement started.`);
        if (outcome === "passed") return yield* answer(`The epic \`${found.id}\` passed: nothing of it is left to build.`);
        const read = yield* at.try("settings-saved", { returns: S.NullOr(S.Json) },
          Effect.tap(restore(found, said.issue, saved, { schema: OWN[found.workflow], changes, by: said.login, check: invalidLimits }, settings),
            // The new run would refuse such roles only after the command has reported its start.
            (own) => own === null ? Effect.void : tryPromise(() => chosenIn(settings, own, ROLES_OF[found.workflow]))));
        if (read.outcome === "failed") return yield* answer(`Cannot restore the settings of \`${found.id}\`. See \`t3 workflow show ${run.id}\`.`);
        if (read.value === null) return yield* answer(`This T3 has no settings of the ${found.workflow} \`${found.id}\`, and ${said.issue} holds no sealed copy it can open. Start it from T3 with its original input.`);
        input = read.value;
        if (tooLarge(OWN[found.workflow], input, settings)) return yield* answer(sizeAdvice(found.workflow));
        // A file of the repository has a history of its own.
        const names = changes?.goal !== undefined && (yield* at.try("goal-file", { returns: S.Boolean, retry: READ_RETRY }, tryPromise(async () => !!await goalFile(project, changes.goal, "HEAD"))));
        if (names?.value) delete input.writers;
        advice = `To go on with a task of your own, write \`/t3 resume {"${found.workflow === EPIC ? "task" : "goal"}": "…"}\`.`;
        // Before anything of the old run ends: the new one could not start.
        const now = input.writers?.length === 0 && (yield* at("request-writers", { returns: Request, retry: READ_RETRY }, readRequest(project, said.issue)));
        if (now) input = { ...input, writers: now.people ?? [now.by] };
        wish = input.writers && { writers: input.writers };
        const unfit = wish && (yield* at("request", { returns: S.NullOr(S.String), retry: READ_RETRY }, requestRefusal(project, said.issue, wish)));
        if (unfit) return yield* answer(`${unfit} Nothing started. ${advice}`);
        if (found.workflow === EPIC) {
          const from = yield* at.try("base", { returns: S.Void, retry: READ_RETRY }, Effect.asVoid(configOf(project, input.base)));
          if (from.outcome === "failed") return yield* answer(`No epic can start from ${input.base ? `the base \`${input.base}\`` : "the checkout as it is"}. Nothing started. See \`t3 workflow show ${run.id}\`.`);
          // Each of these acts for the new epic already. The wait for the old one can take long, so it is a step of its own.
          yield* act("cancel", S.Void, Effect.asVoid(Effect.all(stuck.tree.map((id) => T3.cancel(id, `A new epic goes on with it: ${said.url}`)))), { starts: true, request: wish, advice: stuck.tree.length ? `See \`t3 workflow show ${found.id}\` for the state of the old epic. ${advice}` : advice });
          if (stuck.tree.length) took = `The epic \`${found.id}\` was cancelled before that, and its branches keep its work.`;
          yield* act("ended", S.NullOr(S.Boolean), unlessStopped(run.id, key, Effect.as(endEpics(epics), true)), { starts: true, request: wish, advice });
          const begun = yield* act("begun", S.NullOr(Begun), unlessStopped(run.id, key, begunBy(project, epics, run.id, input.base)), { starts: true, request: wish, advice });
          const { given = null } = input, whole = joined(given, begun);
          input = { ...input, given, ...(whole && { begun: whole }) };
        }
      }
      if ((ofProgram || found?.part) && !going) return yield* answer(elsewhere);
      if (live.length > 0 && !going) return yield* answer(`The ${found.workflow} \`${live[0]}\` is still under way on this issue. \`/t3 stop!\` cuts it off.`);
      const name = going ? found.workflow : command;
      if (!going) {
        if (yield* shut()) return yield* answer(`${SHUT} Nothing started.`);
        const read = yield* at("request", { returns: Request, retry: READ_RETRY }, readRequest(project, said.issue));
        if (read.text === null) return yield* answer(`${untrusted(read)}. Nothing started.`);
        wish = { text: read.text };
        input = name === PROGRAM ? { goal: read.text, writers: read.people } : {};
        if (tooLarge(OWN[name], { task: read.text, ...input }, settings)) return yield* answer(sizeAdvice(name));
      }
      const chosen = { ...input, project, issue: said.issue, ...(ofProgram ? { program: found.id } : {}) };
      // A program ends first what cannot go on of it.
      const start = yield* at("start", { returns: Started }, dispatch(run.id, name, key, chosen, against(wish, undefined, true)));
      if (!start) return;
      if (!start.run) return yield* refused(start, advice);
      const started = start.run;
      took = "";
      began = true;
      // The marker is how a later command finds the run.
      const guard = (action) => bound(unlessStopped(run.id, key, action));
      if (ofProgram) return yield* recordRestart(run.id, project, said.issue, found.id, started, guard);
      const id = name === PROGRAM ? started.slice(0, 8) : started;
      const mark = marker(name, id, "started", started);
      const text = `▶️ The ${name} \`${id}\` started: the run \`${started}\`.`;
      const more = going ? ` It goes on with the work of the epic \`${found.id}\` and closes the issues of that one. Its pull requests, if it has any open, are yours to close once the new ones stand.` : "";
      // A stopped command retrying delivery must not make an older start the newest marker.
      const told = yield* at("reply", { returns: S.NullOr(S.String) }, guard(comment(run.id, project, said.issue, mark, text + more)));
      // The new epic runs, whatever became of the command since. The old issues close only while it still stands.
      if (told && going) took = `The new epic goes on. The issues of the epic \`${found.id}\` that are still open stay so: close them yourself.`;
      if (told && going) yield* act("close", S.NullOr(S.Array(S.String)),
        unlessStopped(run.id, key, closeTasks(run.id, project, said.issue, mark, found.id, text + more)), { request: wish });
      return told;
    }),
);
