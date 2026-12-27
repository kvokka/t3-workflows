// The title and the text that a run gives an issue or a pull request. It sends them once. People edit both, also between the
// effect of a step and its result in T3's journal, and what they wrote stays until the run has other words for the place.
import { fits, giveBody, json, signedIn } from "./gh.mjs";
import { digestOf } from "./proven.mjs";

const S = Schema;

// By the address of an issue, or of the branch of a pull request, whose address nobody knows before its creation. `words`:
// the digest of the title and the text as the run has them. `url`: the address of what has them, once it is known. A branch
// can get another pull request. `sent` stays until GitHub has answered: how many texts and renames there were before, and what
// the request changes, the digest of the body (`body`) and whether the title. `after`: the number of the newest one that the branch had before a creation.
const Sent = S.Struct({ body: S.optional(S.String), title: S.optional(S.Boolean), texts: S.Number, renames: S.Number, after: S.optional(S.Number) });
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
const FIELDS = `title body userContentEdits(first: ${NEWEST}) { totalCount nodes { diff deletedAt editor { ... on Node { id } } } }
  timelineItems(itemTypes: RENAMED_TITLE_EVENT, last: ${NEWEST}) { filteredCount nodes { ... on RenamedTitleEvent { currentTitle } } }`;
const HISTORY = `query($url: URI!) { viewer { id } resource(url: $url) { ... on Issue { ${FIELDS} } ... on PullRequest { ${FIELDS} } } }`;
const historyOf = (at, url) => Effect.gen(function* () {
  const { data: { viewer, resource } } = yield* json(at, "api", "graphql", "-f", `query=${HISTORY}`, "-f", `url=${url}`);
  if (!resource) return yield* Effect.fail(new Error(`GitHub shows nothing at ${url}`));
  const { title, body, userContentEdits: { totalCount, nodes }, timelineItems: { filteredCount, nodes: renamed } } = resource;
  return {
    title, body, texts: totalCount || 1, bodies: totalCount ? nodes.map(({ diff, deletedAt }) => deletedAt ? null : diff ?? "") : [body],
    // The account that wrote each of them, where GitHub still knows it, and the one that this server signs in with now.
    editors: totalCount ? nodes.map(({ editor }) => editor?.id) : [], account: viewer?.id,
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
// What has these `words` at `place`: its address (`url`), or the number behind which it lies where GitHub hasn't answered (`after`).
export const createdAt = (place, words) => Effect.map(entry(place).get, (held) => {
  const { url, sent, words: known } = Option.getOrNull(held) ?? {};
  return url ? { url: known === wordsOf(words) ? url : undefined } : { after: sent?.after };
});
// To call before `words` go out, with `body` as the place gets it, and `noteText` after the answer. `url`: undefined where the
// place is new, which `after` belongs to.
export const sending = (cwd, place, url, words, body, after) => Effect.gen(function* () {
  // A creation brings both, and GitHub counts no rename for it.
  const now = url ? yield* historyOf(cwd, url) : { texts: 0, renames: 0, title: words.title };
  const sent = {
    texts: now.texts, renames: now.renames, ...((now.body === undefined || digest(now.body) !== digest(body)) && { body: digest(body) }), ...(now.title !== words.title && { title: true }), ...(after !== undefined && { after }),
  };
  yield* entry(place).set({ words: wordsOf(words), ...(url && { url }), sent });
});

// `change(body)` for the text of an issue or a pull request (`kind`: how `gh` calls it), where people can be at work at that
// moment. GitHub replaces a text whatever it has become since somebody read it. So the store gets each edit of the run before
// it goes out: the digest of its text and the number of texts there were `before`. The server can have another account later,
// so the edit has the one of that moment (`by`). With that the run finds its own edits in the history, also after a stop. The newest
// other text has the words that count, and the change goes to these once more where they came between. Where it finds no
// room, or somebody answers each edit with another one, people keep their words without it. The record goes once the text is
// as it has to be. Where somebody writes before each edit instead, it stays with the error, and the next attempt goes on
// from it. `change` of a changed text gives the same one. Gives whether the text has the change.
const Edits = S.Array(S.Struct({ digest: S.String, before: S.Number, by: S.optional(S.String) }));
const TRIES = 3; // the edits with the change
const MOST = 2 * TRIES; // those and the ones that give people their words back
const wordsIn = ({ body, bodies, texts, editors }, edits) => {
  const list = [body, ...bodies.slice(1)]; // the newest first, so the one at `i` is number `texts - i`
  const ours = new Set();
  for (const { digest: sent, before, by } of edits) {
    const at = list.findLastIndex((text, i) => texts - i > before && text !== null && !ours.has(i) && digest(text) === sent && (!by || !editors[i] || editors[i] === by));
    if (at >= 0) ours.add(at);
  }
  return list.find((text, i) => text !== null && !ours.has(i)) ?? body;
};
export const amend = (cwd, kind, url, change) => Effect.gen(function* () {
  const record = T3.store.entry(`edits/${encodeURIComponent(url)}`, Edits);
  for (let sent = 0; ; sent++) {
    const at = yield* signedIn(cwd);
    const now = yield* historyOf(at, url);
    const edits = Option.getOrNull(yield* record.get) ?? [];
    const words = wordsIn(now, edits);
    const next = change(words);
    const room = fits(next);
    const to = digest(next) === digest(now.body) || (room && sent < TRIES) ? next : words;
    if (digest(to) === digest(now.body)) {
      yield* record.delete;
      return room ? digest(next) === digest(now.body) : yield* Effect.fail(new Error(`${url} has no room for what the run has to add, and has your text as you wrote it. Shorten it, then resume the run`));
    }
    if (sent === MOST) return yield* Effect.fail(new Error(`Somebody wrote into ${url} right before each of ${MOST} edits of the run, so their last text can be missing there. ` +
      "GitHub has it in the history of the text. Stop what writes there, then resume the run, which puts that text back"));
    const edit = { digest: digest(to), before: now.texts, ...(now.account && { by: now.account }) };
    yield* record.update((held) => [...Option.getOrNull(held) ?? [], edit]);
    yield* giveBody(at, kind, url, to);
  }
});
