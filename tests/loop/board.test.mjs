// The board where the repositories of an epic ask each other: which request and which answer a coder saw, and what a
// submission may declare.
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { records, validate } from "../support/runtime.mjs";

const { board, declare, seenBy, unseen, Requests } = await import("../../workflows/src/loop/board.mjs");
const { coderResult } = await import("../../workflows/src/loop/schemas.mjs");
const { verdictOf } = await import("../../workflows/src/epic/loops.mjs");
beforeEach(() => records.clear());
const epic = (repo) => ({ repo, working: ["client", "server", "other", "proxy"] });
const done = { status: "done", report: "", observations: [] };
const csv = { id: "export", to: "server", need: "CSV", why: "downloads" };
const ready = { from: "client", id: csv.id, status: "done", note: "CSV ready" };
const read = () => board("demo").run();
const ask = (shown, ...requests) => declare("demo", "client", requests, [], shown).run();
const answer = (shown, ...answers) => declare("demo", "server", [], answers, shown).run();
const setup = async () => {
  await ask([], csv);
  await answer(await read(), ready);
  return read();
};

test("parallel declarations merge unseen rows and replay leaves an unchanged board unwritten", async () => {
  const id = "parallel";
  const view = async (repo) => (await seenBy(id, repo).run()).rows;
  const save = (repo, requests, shown = [], answers = []) => declare(id, repo, requests, answers, shown).run();
  await save("client", []);
  assert.ok(!records.has("epic/parallel/board"));
  await Promise.all([
    save("client", [csv]),
    save("other", [{ ...csv, to: "proxy" }]),
    save("server", [{ ...csv, to: "client" }]),
  ]);
  const client = await view("client"), server = await view("server");
  assert.deepEqual(client.map((q) => q.from).sort(), ["client", "server"]);
  assert.deepEqual(server, client);
  const reply = () => save("server", [], server, [ready]);
  await reply();
  const saved = records.get("epic/parallel/board");
  await reply();
  await save("client", [csv], client);
  assert.equal(records.get("epic/parallel/board"), saved);
  assert.equal((await view("other")).length, 1);
  const latest = await view("client");
  assert.deepEqual(unseen(latest, "client").map((q) => q.answer.note), [ready.note]);
  await save("client", [csv], latest);
  const received = records.get("epic/parallel/board");
  await save("client", [csv], latest);
  assert.equal(records.get("epic/parallel/board"), received);
  assert.equal(unseen(await view("client"), "client").length, 0);
});

test("an id reused for another recipient cannot pass with a previous answer", async () => {
  const shown = await setup();
  await ask(shown, { ...csv, to: "proxy" });
  await answer(shown, ready);
  const rows = await read();
  assert.equal(rows[0].answer, null);
  assert.equal(rows[0].seen, false);
  assert.equal(verdictOf([], rows)[0], "failed");
});

test("a reworded request keeps the wording its answerer saw, its revision and its answer", async () => {
  const shown = await setup();
  for (const change of [{ need: "JSON" }, { why: "reports" }]) await ask(shown, { ...csv, ...change });
  assert.deepEqual(await read(), [{ ...shown[0], seen: true }]);
});

test("an answer in flight and an old receipt cannot settle a reopened request", async () => {
  const shown = await setup();
  await ask(shown);
  assert.deepEqual(await read(), []);
  await ask([], csv);
  await answer(shown, ready);
  assert.equal((await read())[0].answer, null);
  await answer(await read(), ready);
  await ask(shown, csv);
  assert.equal(unseen(await read(), "client").length, 1);
  assert.equal(verdictOf([], await read())[0], "failed");
  await ask(await read(), csv);
  await answer(await read(), ready);
  assert.equal(verdictOf([], await read())[0], "passed");
});

test("only the exact answer shown to the asker can be acknowledged", async () => {
  const shown = await setup();
  await answer(shown, { ...ready, status: "refused", note: "unsupported" });
  await ask(shown, csv);
  const changed = await read();
  assert.equal(unseen(changed, "client").length, 1);
  await ask(changed, csv);
  assert.equal(verdictOf([], await read())[0], "passed");
  await answer(await read(), ready);
  await ask(shown, csv);
  assert.equal(unseen(await read(), "client").length, 1);
});

test("only an epic requires an explicit list, including an intentional withdrawal", async () => {
  const shown = await setup();
  const schema = coderResult(epic("client"), shown);
  assert.equal(schema.fields.requests, Requests);
  assert.equal(schema.fields.answers, undefined);
  assert.equal(schema.fields.resolved, undefined);
  assert.equal(coderResult(null, []).fields.requests, undefined);
  assert.equal(validate(schema, { ...done, requests: [] }), true);
  await ask(shown);
  assert.deepEqual(await read(), []);
});

test("requests and both kinds of answer require explanations before they reach the board", async () => {
  const shown = await setup();
  const client = coderResult(epic("client"), shown);
  const server = coderResult(epic("server"), shown);
  for (const blank of ["", " \t\n"]) {
    for (const field of ["need", "why"])
      assert.match(validate(client, { ...done, requests: [{ ...csv, [field]: blank }] }), /need and why/);
    for (const status of ["done", "refused"])
      assert.match(validate(server, { ...done, requests: [], answers: [{ ...ready, status, note: blank }] }), /note/);
  }
});

test("ids are unique per asker and answers must identify one incoming request", async () => {
  const shown = await setup();
  const valid = (requests, answers) => validate(coderResult(epic("server"), shown), { ...done, requests, answers });
  for (const id of ["", " ", " export", "export "]) assert.match(valid([{ ...csv, id }]), /id/);
  for (const to of ["server", "clinet", "platform", "client "])
    assert.match(valid([{ ...csv, to }]), /another repository with a task/);
  assert.equal(valid([{ ...csv, to: "client" }]), true);
  assert.match(valid([{ ...csv, to: "client" }, { ...csv, to: "proxy" }]), /unique/);
  assert.match(valid([], [ready, ready]), /once/);
  assert.match(valid([], [{ ...ready, from: "other" }]), /shown/);
  assert.match(validate(coderResult(epic("other"), shown), { ...done, requests: [], answers: [ready] },
    { onExcessProperty: "error" }), /shown|excess property.*"answers"/s);
  await declare("demo", "other", [csv], [], shown).run();
  const both = await read();
  const answers = [ready, { ...ready, from: "other", note: "second" }];
  assert.equal(validate(coderResult(epic("server"), both), { ...done, requests: [], answers }), true);
  await answer(both, ...answers);
  assert.deepEqual((await read()).map((q) => q.answer.note), ["CSV ready", "second"]);
});
