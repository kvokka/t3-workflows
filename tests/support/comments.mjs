// An issue on the played GitHub where runs say that an epic has started, for the tests of comments. Replies and requests get lost
// there, and others copy, edit and delete comments under the same account.
import assert from "node:assert/strict";
import { keepSettings } from "./records.mjs";
import { records, refused } from "./runtime.mjs";
import { cwd, shop, url } from "./texts.mjs";

const { readAsked } = await import("../../workflows/src/commands/commands.mjs");
const { comment } = await import("../../workflows/src/github/comments.mjs");
const { marker } = await import("../../workflows/src/github/gh.mjs");

export const KEY = "/keys/ours";
export const trusted = (login) => login === "owner";
export const said = { viewerDidAuthor: false, author: { login: "owner" } };
export let hub;
// A new issue, where the run `run` has the key `identity`.
export const scene = (identity = null) => {
  records.clear();
  keepSettings("run", identity);
  hub = shop();
};
// The run of the epic `id` says that it started, or something else that a command finds it by.
export const say = (id, what = "started") => comment("run", cwd, url, marker("epic", id, what, id), "Started").run();
// The epic that a command finds, also for a waiting `stop`.
export const find = async (identity, stop) => (await readAsked(cwd, url, trusted, stop, identity).run()).found?.id;
// The next comments lose their reply, or with `request` never arrive. Gives the text of the last one.
export const lose = async (saying, request) => {
  let text;
  hub.on = (args, go) => args[1] === "comment" ? (text = args.at(-1), !request && go(), refused("offline")) : go();
  await assert.rejects(saying(), /offline/);
  hub.on = null;
  return text;
};
export const copy = (body = hub.written[0].body) => hub.comment(url, body, { forged: true });
export const remove = (one = hub.written[0]) => {
  const { comments } = hub.issues.get(url);
  comments.splice(comments.indexOf(one), 1);
};
export const changes = { edited: () => hub.rewriteComment(hub.written[0], "Mine"), deleted: () => remove() };
