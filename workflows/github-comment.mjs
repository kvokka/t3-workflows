// github-comment: a command of the owner, written as a comment on a GitHub issue. `/t3 program` and `/t3 epic` start
// the workflow of that name on the issue, `/t3 stop` and `/t3 stop!` end what runs there. No model reads a comment.
//
// GitHub calls its hook; the commands and how a repository is connected: README.md, "Commands on an issue".
import { homedir } from "node:os";
import { join } from "node:path";
import { Comment, commandOf, readAsked, readComment } from "./lib/commands.mjs";
import { comment, isCommand, markRead, marker } from "./lib/github.mjs";
import { EPIC, PROGRAM, stopOf } from "./lib/program-keys.mjs";
import { tagOf } from "./lib/program-resume.mjs";
import { startRun } from "./lib/shell.mjs";

const { workflow, webhook, WebhookRequest, step, skip, title, subject } = T3;
const S = Schema;

const OWNERS = ["kvokka"]; // the logins on GitHub whose commands are carried out
// The repositories whose issues take commands, each with its root checkout, a T3 project.
const ROOTS = new Map([["umum-ai/sandcastle", join(homedir(), "proj/work/sandcastle")]]);

const USAGE =
  "The commands, each a comment of its own: `/t3 program`, `/t3 epic`, `/t3 stop` (a program ends after its milestone), `/t3 stop!` (what runs is cut off now).";

// What the issue's comments and body say was started on it: a program by its id, else an epic or a review loop by its
// run's; `milestone`: the issue is of one of the program's milestones. `live`: its runs that have not ended.
const Asked = S.Struct({
  goal: S.String,
  found: S.NullOr(S.Struct({ workflow: S.String, id: S.String, milestone: S.Boolean })),
  live: S.Array(S.String),
});
const askedOf = (root, url) =>
  Effect.gen(function* () {
    const { goal, found } = yield* readAsked(root, url);
    if (!found) return { goal, found, live: [] };
    const runs = yield* T3.runs({ workflow: found.workflow });
    // An epic that builds a milestone is its program's: the command is for the program.
    const [, program] = (found.workflow === EPIC && /^([0-9a-f]{8})\/m\d/.exec(runs.find((r) => r.id === found.id)?.key)) || [];
    const of = program ? { workflow: PROGRAM, id: program, milestone: true } : found;
    const all = program ? yield* T3.runs({ workflow: PROGRAM }) : runs;
    // A program's first run is found by its id before it has its tag.
    const live = all.filter((r) => r.endedAt === null && (r.id.startsWith(of.id) || r.tags.includes(tagOf(of.id))));
    return { goal, found: of, live: live.map((r) => r.id) };
  });

export default workflow(
  "github-comment",
  {
    version: 1,
    payload: WebhookRequest,
    // One run per comment, however often GitHub sends it.
    triggers: [
      webhook("github", {
        key: ({ body }) => {
          const sent = JSON.parse(body);
          return sent.action === "created" && sent.comment ? `comment-${sent.comment.id}` : undefined;
        },
      }),
    ],
    concurrency: 1, // two commands on one issue: the second sees what the first started
  },
  (request, run) =>
    Effect.gen(function* () {
      const sent = JSON.parse(request.body);
      const root = ROOTS.get(sent.repository?.full_name);
      const asks = ({ login, body }) => OWNERS.includes(login) && isCommand(body);
      if (
        request.headers["x-github-event"] !== "issue_comment" ||
        sent.action !== "created" ||
        !root ||
        !Number.isInteger(sent.comment?.id) ||
        !asks({ login: sent.comment.user?.login, body: String(sent.comment.body) })
      )
        return yield* skip("no command of an owner");
      // The request only says where to look: who wrote what is GitHub's word, so a request made up by someone who has
      // the hook's address starts nothing.
      const said = yield* step("comment", { returns: Comment }, readComment(root, sent.repository.full_name, sent.comment.id));
      if (!asks(said) || !said.issue) return yield* skip("no command of an owner on an issue");

      const command = commandOf(said.body);
      yield* title(`${said.body.trim().slice(0, 40)} · ${said.issue}`);
      yield* subject(said.issue);
      yield* step("seen", { returns: S.Number }, markRead(root, [said.node]));
      const reply = (text, mark = marker("command", run.id)) => step("reply", { returns: S.String }, comment(root, said.issue, mark, text));
      if (!command) return yield* reply(USAGE);

      const { goal, found, live } = yield* step("issue", { returns: Asked }, askedOf(root, said.issue));
      const ofProgram = found?.workflow === PROGRAM;
      if (command === "stop" || command === "stop!") {
        if (live.length === 0) return yield* reply("Nothing runs on this issue.");
        if (command === "stop!")
          // The cancelled run tells its issue itself (`onEnd`).
          return yield* step("cancel", { returns: S.Void }, Effect.asVoid(Effect.all(live.map((id) => T3.cancel(id, `The owner stopped it: ${said.url}`)))));
        if (!ofProgram) return yield* reply(`The ${found.workflow} \`${live[0]}\` starts nothing after it: it goes on to its end. \`/t3 stop!\` cuts it off now.`);
        yield* step("stop", { returns: S.Void }, Effect.asVoid(Effect.all(live.map((id) => stopOf(id).set(said.url)))));
        return yield* reply(`The program \`${found.id}\` ends once its milestone is merged or dropped. \`/t3 stop!\` cuts it off now, \`/t3 program\` goes on with it after its end.`);
      }

      if (ofProgram && (found.milestone || command === EPIC))
        return yield* reply(`This issue belongs to the program \`${found.id}\`: \`/t3 program\` on the program's own issue goes on with it.`);
      // A program under way refuses a second run itself, and ends first what cannot go on.
      if (live.length > 0 && !ofProgram) return yield* reply(`The ${found.workflow} \`${live[0]}\` is still under way on this issue. \`/t3 stop!\` cuts it off.`);
      const input = { root, issue: said.issue, ...(command === PROGRAM ? { goal, ...(ofProgram ? { program: found.id } : {}) } : {}) };
      const started = yield* step("start", { returns: S.String }, startRun(command, `github/${said.node}`, input));
      // The marker is how a later command finds the run.
      const id = ofProgram ? found.id : command === PROGRAM ? started.slice(0, 8) : started;
      return yield* reply(`▶️ The ${command} \`${id}\` ${ofProgram ? "goes on" : "started"}: the run \`${started}\`.`, marker(command, id, "started", started));
    }),
);
