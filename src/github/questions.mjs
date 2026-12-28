// The questions a run asks its owner: in T3, with a notice there and on the run's issue.
import { executionOf, stillWanted, wanted } from "../engine/executions.mjs";
import { notify } from "../engine/notices.mjs";
import { step } from "../engine/step.mjs";
import { bullets } from "../engine/text.mjs";
import { comment } from "./comments.mjs";
import { marker } from "./gh.mjs";
import { endsWork } from "./issues.mjs";

// The kinds of questions, which T3 lists them by: what the owner is to do. Every workflow declares them all, as T3 has
// one label per kind for all workflows.
export const ASKS = { question: "An agent asks", plan: "Plan to approve", work: "Work to accept", stuck: "Run is stuck" };

// A question to the owner holds what they decide by, in this order. First `decide`, what is to be decided, which reads
// on its own. Then `why` the run does not decide it, as a sentence, and `facts`, what speaks for and against each
// choice. Last comes `folded`, by its heading, what they may look up (a plan, a summary, folders). An empty one is left
// out. Of the `data` of a question T3 shows `body` alone, and of a choice's description two lines, about 80 characters.
// `kind` is one of `ASKS`.
// The issue and pending notice get the public question. Only the T3 ask gets `private_`, the private details.
export const questions = (cwd, issue, runId, { thread }) => (name, { title, kind, choices, decide, why, facts = [], folded = {} }, private_ = "") =>
  Effect.gen(function* () {
    const join = (...parts) => parts.filter(Boolean).join("\n\n");
    const head = join(`**${decide}**`, `Why you are asked: ${why}`, ...facts);
    const more = Object.entries(folded).map(([what, text]) => text && `<details>\n<summary>${what}</summary>\n\n${text.trim()}\n\n</details>`);
    const text = (note) =>
      join(
        `## ${title}`,
        head,
        `**The choices**\n\n${bullets(choices.map((c) => `\`${c.value}\`: ${c.description}`))}`,
        `The run ${runId} waits. Answer it in T3, or \`t3 workflow signal --run ${runId} --wait ${name} '{"choice":"<choice>","reason":"<text>"}'\`.${note}`,
        ...more,
      );
    if (issue)
      yield* step.try(`gh-${name}`, { returns: Schema.String, asks: endsWork }, comment(runId, cwd, issue, marker("ask", runId, name), text(" A comment here does not answer it."), wanted(runId)));
    yield* notify(`notify-${name}`, thread, runId, text(""), wanted(runId));
    // Both can stand in the journal since long before this, and somebody can have closed the issue meanwhile.
    yield* stillWanted(runId, name);
    const answer = yield* T3.ask(name, { title, kind, choices, data: { body: join(head, private_, issue && `On GitHub: ${issue}`, ...more) } });
    executionOf(runId).begun.add(name);
    return answer;
  });
