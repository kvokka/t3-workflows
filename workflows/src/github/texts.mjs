// The title and the text that a run gives an issue or a pull request. It sends them once. People edit both, also between the
// effect of a step and its result in T3's journal, and what they wrote stays until the run has other words for the place.
import { fits, giveBody, json } from "./gh.mjs";
import { digestOf } from "./proven.mjs";

const S = Schema;

// By the address of an issue, or of the branch of a pull request, whose address nobody knows before its creation. `words`:
// the digest of the title and the text as the run has them. `url`: the address of what has them, once it is known. A branch
// can get another pull request. `sent` stays until GitHub has answered: how many texts and renames there were before, and what
// the request changes, the digest of the body (`body`) and whether the title.
const Sent = S.Struct({ body: S.optional(S.String), title: S.optional(S.Boolean), texts: S.Number, renames: S.Number });
const Given = S.Struct({ words: S.String, url: S.optional(S.String), sent: S.optional(Sent) });
const entry = (place) => T3.store.entry(`texts/${encodeURIComponent(place)}`, Given);
const digest = (body) => digestOf(body.trimEnd());
const wordsOf = ({ title, body }) => digest(`${title}\n${body}`);

// What is at `url` has these words of the run, or had them before people went on with it.
export const noteText = (place, url, words) => entry(place).set({ words: wordsOf(words), url });
// The same right after a creation with these words, unless the run has sent others since.
export const noteFirst = (place, url, words) => entry(place).update((held) => Option.getOrNull(held) ?? { words: wordsOf(words), url });

// GitHub keeps every text of a place, the newest first and the one of its creation last, once somebody has edited it. Its
// `totalCount` of a timeline also counts the events that the query leaves out.
const NEWEST = 100;
const FIELDS = `title body userContentEdits(first: ${NEWEST}) { totalCount nodes { diff deletedAt editor { login } } }
  timelineItems(itemTypes: RENAMED_TITLE_EVENT, last: ${NEWEST}) { filteredCount nodes { ... on RenamedTitleEvent { currentTitle } } }`;
const HISTORY = `query($url: URI!) { viewer { login } resource(url: $url) { ... on Issue { ${FIELDS} } ... on PullRequest { ${FIELDS} } } }`;
const historyOf = (cwd, url) => Effect.gen(function* () {
  const { data: { viewer, resource } } = yield* json(cwd, "api", "graphql", "-f", `query=${HISTORY}`, "-f", `url=${url}`);
  if (!resource) return yield* Effect.fail(new Error(`GitHub shows nothing at ${url}`));
  const { title, body, userContentEdits: { totalCount, nodes }, timelineItems: { filteredCount, nodes: renamed } } = resource;
  return {
    title, body, texts: totalCount || 1, bodies: totalCount ? nodes.map(({ diff, deletedAt }) => deletedAt ? null : diff ?? "") : [body],
    // Whose edit each one is not: another account than that of the workflows made it.
    theirs: totalCount ? nodes.map(({ editor }) => !!viewer?.login && !!editor?.login && editor.login !== viewer.login) : [false],
    renames: filteredCount, titles: renamed.map(({ currentTitle }) => currentTitle).reverse(),
  };
});
// Whether a request without an answer has reached GitHub: the place has had since then what the request changes, its body, its
// title, or both. One alone can come from a person who went back to it. Where GitHub no longer shows all that people did since
// then, it counts as arrived, and their words stay.
const arrived = ({ texts, bodies, renames, titles }, title, sent) => {
  const since = texts - sent.texts, renamed = renames - sent.renames;
  const brought = !sent.body || bodies.slice(0, since).some((body) => body === null || digest(body) === sent.body);
  const named = !sent.title || titles.slice(0, renamed).includes(title);
  return since > NEWEST || renamed > NEWEST || (brought && named);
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
  // A creation brings both, and GitHub counts no rename for it.
  const now = url ? yield* historyOf(cwd, url) : { texts: 0, renames: 0, title: words.title };
  const sent = {
    texts: now.texts, renames: now.renames, ...((now.body === undefined || digest(now.body) !== digest(body)) && { body: digest(body) }), ...(now.title !== words.title && { title: true }),
  };
  yield* entry(place).set({ words: wordsOf(words), ...(url && { url }), sent });
});

// `change(body)` for the text of an issue or a pull request (`kind`: how `gh` calls it), where people can be at work at that
// moment. GitHub replaces a text whatever it has become since somebody read it. So the store gets each edit of the run before
// it goes out, the digest of its text and the number of texts there were `before`. With that the run finds its own edits in
// the history, also after a stop. The newest other text has the words that count, and the change goes to these once more
// where they came between. Where it finds no room, or somebody answers each edit with another one, people keep their words
// without it. The record goes once the text is as it has to be. `change` of a changed text gives the same one.
const Edits = S.Array(S.Struct({ digest: S.String, before: S.Number }));
const TRIES = 3;
const wordsIn = ({ body, bodies, texts, theirs }, edits) => {
  const list = [body, ...bodies.slice(1)]; // the newest first, so the one at `i` is number `texts - i`
  const ours = new Set();
  for (const edit of edits) {
    const at = list.findLastIndex((text, i) => texts - i > edit.before && text !== null && !theirs[i] && !ours.has(i) && digest(text) === edit.digest);
    if (at >= 0) ours.add(at);
  }
  return list.find((text, i) => text !== null && !ours.has(i)) ?? body;
};
export const amend = (cwd, kind, url, change) => Effect.gen(function* () {
  const record = T3.store.entry(`edits/${encodeURIComponent(url)}`, Edits);
  for (let left = TRIES; ; left--) {
    const now = yield* historyOf(cwd, url);
    const edits = Option.getOrNull(yield* record.get) ?? [];
    const words = wordsIn(now, edits);
    const next = change(words);
    const room = fits(next);
    const to = digest(next) === digest(now.body) || (room && left > 0) ? next : words;
    if (digest(to) === digest(now.body)) {
      yield* record.delete;
      return room ? undefined : yield* Effect.fail(new Error(`${url} has no room for what the run has to add, and has your text as you wrote it. Shorten it, then resume the run`));
    }
    yield* record.set([...edits, { digest: digest(to), before: now.texts }]);
    yield* giveBody(cwd, kind, url, to);
  }
});
