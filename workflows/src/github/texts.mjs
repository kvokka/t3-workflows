// The title and the text that a run gives an issue or a pull request. It sends them once. People edit both, also between the
// effect of a step and its result in T3's journal, and what they wrote stays until the run has other words for the place.
import { fits, giveBody, json } from "./gh.mjs";
import { PROOF_LINES } from "./markers.mjs";
import { digestOf } from "./proven.mjs";

const S = Schema;

// By the address of an issue, or of the branch of a pull request, whose address nobody knows before its creation. `words`:
// the digest of the title and the text as the run has them. `url`: the address of what has them, once it is known. A branch
// can get another pull request. `sent` stays until GitHub has answered: the digest of the body as it goes out, and how many
// texts and renames there were before. `open`: the issue that the text named to close, until the run took that back.
const Given = S.Struct({
  words: S.String, url: S.optional(S.String), sent: S.optional(S.Struct({ body: S.String, texts: S.Number, renames: S.Number })),
  open: S.optional(S.String),
});
const entry = (place) => T3.store.entry(`texts/${encodeURIComponent(place)}`, Given);
const digest = (body) => digestOf(body.trimEnd());
const wordsOf = ({ title, body }) => digest(`${title}\n${body}`);

// What is at `url` has these words of the run, or had them before people went on with it.
export const noteText = (place, url, words) => entry(place).set({ words: wordsOf(words), url });
// The issue stays open for now, though the words of the run at `place` said that the merge closes it. `openIn` gives it.
export const noteOpen = (place, issue) => entry(place).update((held) => Option.isSome(held) ? { ...held.value, open: issue } : undefined);
export const openIn = (place) => Effect.map(entry(place).get, (held) => Option.getOrNull(held)?.open);

// GitHub keeps every text of a place, the newest first and the one of its creation last, once somebody has edited it. Its
// `totalCount` of a timeline also counts the events that the query leaves out.
const NEWEST = 100;
const FIELDS = `body userContentEdits(first: ${NEWEST}) { totalCount nodes { diff deletedAt } }
  timelineItems(itemTypes: RENAMED_TITLE_EVENT, last: ${NEWEST}) { filteredCount nodes { ... on RenamedTitleEvent { currentTitle } } }`;
const HISTORY = `query($url: URI!) { resource(url: $url) { ... on Issue { ${FIELDS} } ... on PullRequest { ${FIELDS} } } }`;
const historyOf = (cwd, url) => Effect.gen(function* () {
  const { data: { resource } } = yield* json(cwd, "api", "graphql", "-f", `query=${HISTORY}`, "-f", `url=${url}`);
  if (!resource) return yield* Effect.fail(new Error(`GitHub shows nothing at ${url}`));
  const { body, userContentEdits: { totalCount, nodes }, timelineItems: { filteredCount, nodes: renamed } } = resource;
  return {
    body, texts: totalCount || 1, bodies: totalCount ? nodes.map(({ diff, deletedAt }) => deletedAt ? null : diff ?? "") : [body],
    renames: filteredCount, titles: renamed.map(({ currentTitle }) => currentTitle).reverse(),
  };
});
// Whether a request without an answer has reached GitHub: the place has had its body or its title since. Where GitHub no
// longer shows all that people did since then, it counts as arrived, and their words stay.
const arrived = ({ texts, bodies, renames, titles }, title, sent) => {
  const since = texts - sent.texts, renamed = renames - sent.renames;
  return since > NEWEST || renamed > NEWEST ||
    bodies.slice(0, since).some((body) => body === null || digest(body) === sent.body) || titles.slice(0, renamed).includes(title);
};
// What became of `words`, `{ title, body }`, for the issue or the pull request `url`. They are `due` where the run has to
// send them. They have `arrived` with an edit that got no answer, or the store has `known` them since before.
export const textAt = (cwd, place, url, words) => Effect.gen(function* () {
  const known = Option.getOrNull(yield* entry(place).get);
  if (known?.words !== wordsOf(words) || (known.url && known.url !== url)) return "due";
  return !known.sent ? "known" : arrived(yield* historyOf(cwd, url), words.title, known.sent) ? "arrived" : "due";
});
// To call before `words` go out, with `body` as the place gets it, and `noteText` after the answer. `url`: undefined where the
// place is new.
export const sending = (cwd, place, url, words, body) => Effect.gen(function* () {
  const { texts, renames } = url ? yield* historyOf(cwd, url) : { texts: 0, renames: 0 };
  yield* entry(place).set({ words: wordsOf(words), ...(url && { url }), sent: { body: digest(body), texts, renames } });
});

// The history shows what a run made of a text. Runs with other keys give it other signatures, and a run without a key gives
// it none, so the comparison leaves the signature out.
const unsigned = (text) => text.replaceAll(PROOF_LINES, "");
const trace = (text) => `${unsigned(text) === text ? "plain" : "signed"} ${digest(unsigned(text))}`;
const tracesOf = (text, next) => digest(next) === digest(text) ? []
  : [`signed ${digest(unsigned(next))}`, ...(digest(unsigned(next)) === digest(text) ? [] : [`plain ${digest(unsigned(next))}`])];
// The newest text among `texts`, the newest first, that no run wrote with `change`. A run changes each text once. If the
// same one comes again, a person has put it back. A run that wrote over newer words gives them back after that.
const wordsIn = (texts, change) => {
  const due = []; // the `trace` of each change that a run can have written, and the text that it is `of`
  let words;
  for (const text of texts.toReversed()) {
    if (text === null) continue;
    const at = due.findIndex((one) => one.trace === trace(text));
    if (at < 0) {
      words = text;
      due.push(...tracesOf(text, change(text)).map((trace) => ({ trace, of: text })));
      continue;
    }
    const [{ of }] = due.splice(at, 1);
    if (of !== words) due.push({ trace: trace(change(words)), of: words });
  }
  return words;
};
// `change(body)` for the text of an issue or a pull request (`kind`: how `gh` calls it), where people can be at work at that
// moment. GitHub replaces a text whatever it has become since somebody read it. So the run reads the history again after its
// edit, and the change goes to the words that came between. The history has them also after a stop. Where the change finds no
// room, or somebody answers each edit with another one, people keep their words without it. `change` of a changed text gives
// the same one.
const TRIES = 3;
export const amend = (cwd, kind, url, change) => Effect.gen(function* () {
  for (let left = TRIES; ; left--) {
    const { body, bodies } = yield* historyOf(cwd, url);
    const words = wordsIn([body, ...bodies.slice(1)], change);
    const next = change(words);
    if (digest(next) === digest(body)) return;
    if (left && fits(next)) {
      yield* giveBody(cwd, kind, url, next);
      continue;
    }
    if (digest(words) !== digest(body)) yield* giveBody(cwd, kind, url, words);
    if (fits(next)) return;
    return yield* Effect.fail(new Error(`${url} has no room for what the run has to add, and has your text as you wrote it. Shorten it, then resume the run`));
  }
});
