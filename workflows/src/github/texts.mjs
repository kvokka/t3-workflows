// The title and the text that a run gives an issue or a pull request. It sends them once. People edit both, also between the
// effect of a step and its result in T3's journal, and what they wrote stays until the run has other words for the place.
import { fits, gh, json } from "./gh.mjs";
import { digestOf } from "./proven.mjs";

const S = Schema;

// By the address of an issue, or of the branch of a pull request, whose address nobody knows before its creation. `words`:
// the digest of the title and the text as the run has them. `url`: the address of what has them, once it is known. A branch
// can get another pull request. `sent` stays until GitHub has answered: the digest of the body as it goes out, and how many
// texts and renames there were before.
const Given = S.Struct({
  words: S.String, url: S.optional(S.String), sent: S.optional(S.Struct({ body: S.String, texts: S.Number, renames: S.Number })),
});
const entry = (place) => T3.store.entry(`texts/${encodeURIComponent(place)}`, Given);
const digest = (body) => digestOf(body.trimEnd());
const wordsOf = ({ title, body }) => digest(`${title}\n${body}`);

// What is at `url` has these words of the run, or had them before people went on with it.
export const noteText = (place, url, words) => entry(place).set({ words: wordsOf(words), url });
// The next words of the run go out whatever they are.
export const forgetText = (place) => entry(place).delete;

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
// Whether the run still has to send `words`, `{ title, body }`, to the issue or the pull request `url`.
export const isDue = (cwd, place, url, words) => Effect.gen(function* () {
  const known = Option.getOrNull(yield* entry(place).get);
  if (known?.words !== wordsOf(words) || (known.url && known.url !== url)) return true;
  return !!known.sent && !arrived(yield* historyOf(cwd, url), words.title, known.sent);
});
// To call before `words` go out, with `body` as the place gets it, and `noteText` after the answer. `url`: undefined where the
// place is new.
export const sending = (cwd, place, url, words, body) => Effect.gen(function* () {
  const { texts, renames } = url ? yield* historyOf(cwd, url) : { texts: 0, renames: 0 };
  yield* entry(place).set({ words: wordsOf(words), ...(url && { url }), sent: { body: digest(body), texts, renames } });
});

// `change(body)` for the text of an issue or a pull request (`kind`: how `gh` calls it), where people can be at work at that
// moment. GitHub replaces a text whatever it has become since somebody read it. So the run looks at the history after its
// edit: the newest words that are no earlier change of a run have to be what the text consists of. `change` of a changed
// text gives the same one.
export const amend = (cwd, kind, url, change) => Effect.gen(function* () {
  const sent = new Set();
  for (;;) {
    const { body, bodies } = yield* historyOf(cwd, url);
    const changed = new Set();
    let words = body;
    for (const text of [body, ...bodies.slice(1)].toReversed()) {
      if (text === null) continue;
      if (!changed.has(digest(text))) words = text;
      changed.add(digest(change(text)));
    }
    const next = change(words);
    if (digest(next) === digest(body) || sent.has(next)) return;
    if (!fits(next)) return yield* Effect.fail(new Error(`${url} has no room for what the run has to add. Nothing changed there. Shorten its text, then resume the run`));
    yield* gh(cwd, kind, "edit", url, "--body", next);
    sent.add(next);
  }
});
