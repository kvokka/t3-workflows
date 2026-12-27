// Branches and pull requests: pushed only at accepted commits, made as drafts, and checked around each change.
import { wanted, watched } from "../engine/executions.mjs";
import { lookingAgain } from "../engine/network.mjs";
import { READ_RETRY, step, tryPromise } from "../engine/step.mjs";
import { bullets } from "../engine/text.mjs";
import { tipOf } from "../git/source.mjs";
import { git } from "../git/tree.mjs";
import { checkOrigin, checkPushAddress } from "../project/host.mjs";
import { PLATFORM } from "../project/platform.mjs";
import { BODY_LIMIT, fit, gh, json } from "./gh.mjs";
import { endsWork } from "./issues.mjs";
import { amend, createdAt, noteText, sending, textAt } from "./texts.mjs";

const S = Schema;

// `branch` on GitHub, when it has commits beyond `base`; whether it has.
// shortcut: the remote is `origin`; take the address from gh once a checkout names its GitHub remote otherwise.
export const hasCommits = (cwd, head, base) =>
  Effect.map(git(cwd, "rev-list", "--count", `${base}..${head}`), (count) => count !== "0");
// A member push can trigger hosted CI that pins the platform's commit. Check origin inside the member's step, even
// when the platform's push was recorded before a pause.
export const platformFirst = (repos) => repos.toSorted((a, b) => Number(b.repo === PLATFORM) - Number(a.repo === PLATFORM));
// A push of the run `run` goes out while somebody wants its work. `before`: what each attempt does first, such as `draftsAgain`. A person can change a pull
// request while GitHub fails for a moment.
export const pushCommit = (run, cwd, branch, head, { platform, before = Effect.void } = {}) => lookingAgain(Effect.gen(function* () {
  yield* wanted(run);
  const ref = `refs/heads/${branch}`;
  if (platform && (platform.repo !== PLATFORM || (yield* tryPromise(() => tipOf(platform.path, branch))) !== platform.head))
    return yield* Effect.fail(new Error(`The platform's commit is unavailable on origin/${branch}`));
  yield* before;
  yield* checkOrigin(run, cwd);
  yield* tryPromise(() => checkPushAddress(cwd)); // a person can have changed it since the run began
  yield* git(cwd, "push", "--no-follow-tags", "origin", `${head}:${ref}`);
}));
export const push = (run, cwd, branch, base, head, before) =>
  Effect.gen(function* () {
    if (!(yield* hasCommits(cwd, head, base))) return false;
    yield* pushCommit(run, cwd, branch, head, { before });
    return true;
  });

// Preview failures are shown alongside links. Once the work passed, T3 must retry any missing delivery
// without repeating the review, pushes or pull requests it already journalled.
export const delivery = (required, name, returns, body, retry) =>
  required ? Effect.map(step(name, { returns, retry }, body), (value) => ({ outcome: "done", value })) : step.try(name, { returns, retry, asks: endsWork }, body);

const fields = "url state isDraft headRefName headRefOid headRepository { id } baseRefName body";
const targetFields = "id url defaultBranchRef { name }";
const LIST = `query($owner: String!, $name: String!, $branch: String!, $ref: String!, $endCursor: String) {
  repository(owner: $owner, name: $name) {
    ${targetFields}
    pushed: ref(qualifiedName: $ref) { target { oid } }
    pullRequests(first: 100, after: $endCursor, headRefName: $branch) {
      nodes { ${fields} title } pageInfo { hasNextPage endCursor }
    }
  }
}`;
const VIEW = `query($owner: String!, $name: String!, $url: URI!) {
  repository(owner: $owner, name: $name) { ${targetFields} }
  resource(url: $url) { ... on PullRequest { ${fields} } }
}`;
// gh resolves the target from the checkout independently of the supplied PR URL.
const queryPulls = (cwd, query, variable, ...flags) =>
  json(cwd, "api", "graphql", "-f", `query=${query}`, "-F", "owner={owner}", "-F", "name={repo}", "-f", variable, ...flags);
const LANDED = ["OPEN", "MERGED"]; // a person can merge one as soon as it is ready
const matches = (p, target, branch, states = ["OPEN"]) =>
  states.includes(p.state) && p.url.startsWith(`${target.url}/pull/`) && p.baseRefName === target.defaultBranchRef.name &&
  target.id && p.headRepository?.id === target.id && p.headRefName === branch && typeof p.isDraft === "boolean";
const mismatch = (url, branch, head, state = "open") => Effect.fail(new Error(`${url} must be ${state} from this repository's ${branch} at ${head} into its default branch`));

// Create as draft. The ready step reads GitHub again after the last edit, including on replay. The title and the text go out
// once, and people may edit them from then on. A lost reply hides the address, so the store knows the place by its branch.
const placeOf = (target, branch) => `${target.url}/tree/${branch}`;
// What closes an issue with the merge, and what a run makes of that for the time of a draft. GitHub doesn't show the comment,
// which tells it from the words of a person.
const closes = (issue) => `Closes ${issue}.`;
const heldOpen = (issue) => `Part of ${issue}.<!-- closes -->`;
// `closing`: the issue that `body` closes in this way, where it does.
// `before`: what each attempt begins with.
export const pullRequest = (cwd, branch, head, { title, body, draft, closing, before = Effect.void }) =>
  lookingAgain(Effect.gen(function* () {
    yield* before;
    const pages = yield* queryPulls(cwd, LIST, `branch=${branch}`, "-f", `ref=refs/heads/${branch}`, "--paginate", "--slurp");
    const target = pages[0].data.repository;
    const base = target.defaultBranchRef.name;
    const place = placeOf(target, branch);
    const words = { title: title.slice(0, 200).trim(), body: fit(body(target.url), BODY_LIMIT) };
    const text = ["--title", words.title, "--body", words.body];
    const list = pages.flatMap((page) => page.data.repository.pullRequests.nodes);
    const open = list.find((p) => matches(p, target, branch));
    if (!open) {
      const merged = list.find((p) => p.headRefOid === head && matches(p, target, branch, ["MERGED"]));
      if (merged) return merged.url;
      const own = list.filter((p) => p.headRepository?.id === target.id && p.headRefName === branch), numberOf = ({ url }) => Number(url.split("/").at(-1));
      // T3 can have lost the reply to its creation or the end of this step, and by now a person can have closed it or given it another target.
      const before = yield* createdAt(place);
      // A T3 that knows nothing of the branch can have lost its store, and no person makes a branch of this name.
      const since = (p) => before.url === undefined && before.after === undefined ? true : p.url === before.url || numberOf(p) > before.after;
      const made = own.find((p) => since(p) && !matches(p, target, branch, ["MERGED"]));
      if (made) return yield* mismatch(made.url, branch, head);
      // A pull request shows the branch as origin has it. Somebody can have pushed there since the run did.
      const tip = target.pushed?.target.oid;
      if (tip && tip !== head) return yield* Effect.fail(new Error(`${branch} on GitHub is at ${tip} and not at ${head}, the commit that the run accepted. Move that branch back, then resume the run`));
      yield* sending(cwd, place, undefined, words, words.body, Math.max(0, ...own.map(numberOf)));
      const url = yield* gh(cwd, "pr", "create", "--head", branch, "--base", base, "--draft", ...text);
      yield* noteText(place, url, words);
      return url;
    }
    if (open.headRefOid !== head) return yield* mismatch(open.url, branch, head);
    if (draft && !open.isDraft) return yield* Effect.fail(new Error(`${open.url} is already ready for review`));
    if ((yield* textAt(cwd, place, open.url, words)) === "due") {
      if (open.title !== words.title || open.body !== words.body) {
        yield* sending(cwd, place, open.url, words, words.body);
        yield* gh(cwd, "pr", "edit", open.url, ...text);
      }
    } else {
      // The same words as before a way back to draft: the merge closes the issue again, and people keep what they wrote.
      if (!(yield* amend(cwd, "pr", open.url, (text) => closing ? text.replaceAll(heldOpen(closing), closes(closing)) : text)))
        return yield* Effect.fail(new Error(`${open.url} leaves ${closing} open after its merge, since somebody wrote the old line back at each edit of the run. Resume the run, which changes it.`));
    }
    yield* noteText(place, open.url, words);
    return open.url;
  }));

const publication = (run) => T3.store.entry(`pulls/${run}`, S.Array(S.Struct({
  url: S.String, head: S.String, changed: S.Boolean,
})));
export const forgetPulls = (run) => publication(run).delete;
// Whether each of `pulls`, once made ready, still offers its commit. A person can have merged one by then.
export const stillReady = (branch, pulls) => Effect.gen(function* () {
  for (const { path, head, url } of pulls) {
    const { data: { repository: target, resource: now } } = yield* queryPulls(path, VIEW, `url=${url}`);
    if (now?.url !== url || now.headRefOid !== head || now.isDraft || !matches(now, target, branch, LANDED))
      return yield* mismatch(url, branch, head, "ready or merged");
  }
});
// `wanted` right before the run makes one of `pulls` ready. Their merge can close the issue, and the word of the end is due all the same.
const wantedReady = (run, pulls) => Effect.gen(function* () {
  if (!watched(run)) return;
  let merged = 0;
  for (const { path, url } of pulls) if ((yield* queryPulls(path, VIEW, `url=${url}`)).data.resource?.state === "MERGED") merged++;
  if (merged < pulls.length || !merged) yield* wanted(run);
});
const viewPull = (path, url) => json(path, "pr", "view", url, "--json", "state,isDraft,headRefOid");
const stateOf = (p) => !p ? "state unavailable" : p.state !== "OPEN" ? p.state.toLowerCase() : p.isDraft ? "draft" : "ready";
// What `pulls` are by now, for a report that comes without a check of them, as the step `name`: by address. A person can merge or close one at any time, or make it
// ready.
export const pullStates = (name, pulls) => step(name, { returns: S.Record(S.String, S.String), retry: READ_RETRY }, Effect.gen(function* () {
  const states = {};
  for (const { path, url } of pulls) states[url] = stateOf(yield* Effect.orElseSucceed(viewPull(path, url), () => null));
  return states;
}));
export const isOver = (state) => ["merged", "closed"].includes(state);
export const cancelledPulls = (project, run) => Effect.gen(function* () {
  const lines = [];
  for (const { url, head } of Option.getOrNull(yield* publication(run).get) ?? []) {
    const p = yield* Effect.orElseSucceed(viewPull(project, url), () => null);
    lines.push(`${url} — ${stateOf(p)}${p ? ` at ${p.headRefOid}` : ""}${p?.headRefOid === head ? "" : ` (expected ${head})`}`);
  }
  return lines.length ? `\n\n## Pull requests at cancellation\n\n${bullets(lines)}` : "";
});

// Before each attempt to push more work to `branch`: each open pull request of it in the repositories at `paths` is a draft again, whoever made it ready, and closes `issue` no more.
// `heads`: the commit that goes to each, where one that has it already stays as it is.
export const draftsAgain = (run, branch, paths, issue, heads) => Effect.gen(function* () {
  yield* wanted(run);
  const back = [];
  for (const path of paths) yield* checkOrigin(run, path);
  for (const path of paths) {
    const pages = yield* queryPulls(path, LIST, `branch=${branch}`, "-f", `ref=refs/heads/${branch}`, "--paginate", "--slurp");
    const target = pages[0].data.repository;
    // A person can have opened one beside it, such as into the branch of a release.
    const own = pages.flatMap((page) => page.data.repository.pullRequests.nodes).filter((p) => p.state === "OPEN" && p.headRepository?.id === target.id && p.headRefName === branch);
    const open = own.find((p) => matches(p, target, branch)) ?? own[0];
    if (!open) continue;
    if (!matches(open, target, branch)) return yield* mismatch(open.url, branch, open.headRefOid);
    if (heads && open.headRefOid === heads[path]) continue;
    // An attempt before this one can have made the draft, or a person.
    if (!open.isDraft || open.body.includes(closes(issue))) back.push({ path, url: open.url, head: open.headRefOid, changed: true });
  }
  if (back.length) yield* setPulls(run, branch, back, issue);
  return back.map(({ url }) => url);
});

// GitHub has no transaction across repositories. Revalidate the whole set on both
// sides of the writes, and each head immediately before its own transition. `changed` of one in `given`: it goes back to draft though this run never made it ready.
export const setPulls = (run, branch, given, backToDraft) =>
  lookingAgain(Effect.gen(function* () {
    const pulls = [];
    // A person can have merged one that was ready. It has no way back, and later work gets a new one.
    for (const pull of given) if (!backToDraft || (yield* queryPulls(pull.path, VIEW, `url=${pull.url}`)).data.resource?.state !== "MERGED") pulls.push(pull);
    if (!pulls.length) return;
    const entry = publication(run);
    const prior = Option.getOrNull(yield* entry.get) ?? [];
    const tracked = pulls.map(({ head, url, changed }) => ({
      head, url, changed: !!changed || prior.some((p) => p.url === url && p.head === head && p.changed),
    }));
    yield* entry.set(tracked);
    const read = ({ path, head, url }) => Effect.gen(function* () {
      const { data: { repository: target, resource: open } } = yield* queryPulls(path, VIEW, `url=${url}`);
      if (!target || open?.url !== url || !matches(open, target, branch, draft ? undefined : LANDED) || open.headRefOid !== head)
        return yield* mismatch(url, branch, head);
      return { ...open, target };
    });
    const draft = Boolean(backToDraft);
    const closing = closes(backToDraft);
    for (const pull of pulls) yield* read(pull);
    for (const [i, pull] of pulls.entries()) {
      const { path, url } = pull;
      let open = yield* read(pull);
      // That look can take long, and the last one before the change is at the head.
      if (!draft && open.isDraft) open = yield* Effect.andThen(wantedReady(run, pulls), read(pull));
      if (open.isDraft !== draft && (!draft || tracked[i].changed)) {
        // The reply can get lost. The way back has to know of the change all the same.
        if (!draft) {
          tracked[i].changed = true;
          yield* entry.set(tracked);
        }
        yield* gh(path, "pr", "ready", url, ...(draft ? ["--undo"] : []));
        if (draft) {
          tracked[i].changed = false;
          yield* entry.set(tracked);
        }
      }
      // Also without that line, which an attempt before this one can have changed.
      if (draft) yield* amend(path, "pr", url, (text) => text.replaceAll(closing, heldOpen(backToDraft)));
    }
    for (const pull of pulls) {
      const after = yield* read(pull);
      if (draft && !after.isDraft)
        return yield* Effect.fail(new Error(`${pull.url} is still ready. Check its head and return it to draft before resuming.`));
      if (draft && after.body.includes(closing))
        return yield* Effect.fail(new Error(`${pull.url} closes ${backToDraft} with its merge again, since somebody wrote that line back at each edit of the run. Resume the run, which changes it.`));
      if (after.isDraft !== draft) return yield* mismatch(pull.url, branch, pull.head);
    }
  }));

// A repository without a pull request cannot tie two others into a cycle.
export const mergeOrder = (names, seams) => {
  // Mutual reachability partitions the plan into groups. Keep plan order inside
  // each group, and wait for every provider outside it before landing any member.
  const providers = new Map(names.map((name) => [name, new Set()]));
  for (const { provider, consumers } of seams)
    if (providers.has(provider)) for (const consumer of consumers) providers.get(consumer)?.add(provider);
  for (const via of names)
    for (const deps of providers.values())
      if (deps.has(via)) for (const dep of providers.get(via)) deps.add(dep);
  const order = [];
  const waiting = new Set(names);
  while (waiting.size) {
    const free = [...waiting].filter((name) =>
      [...providers.get(name)].every((dep) => !waiting.has(dep) || providers.get(dep).has(name)));
    for (const name of free) {
      if (!waiting.has(name)) continue;
      for (const peer of free)
        if ((name === peer || providers.get(name).has(peer)) && waiting.delete(peer)) order.push(peer);
    }
  }
  return order;
};
