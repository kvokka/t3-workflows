import assert from "node:assert/strict";
import test from "node:test";
import { validate } from "./test-runtime.mjs";

const { board, declare, unseen, Requests } = await import("./requests.mjs");
const { coderResult } = await import("./review-loop-schemas.mjs");
const { verdictOf } = await import("./epic-loops.mjs");
const epic = (repo) => ({ repo, working: ["client", "server", "other", "proxy"] });
const done = { status: "done", report: "", observations: [] };
const csv = { id: "export", to: "server", need: "CSV", why: "downloads" };
const ready = { from: "client", id: csv.id, status: "done", note: "CSV ready" };
const read = () => board("demo").run();
const ask = (shown, ...requests) => declare("demo", "client", requests, [], shown).run();
const answer = (shown, ...answers) => declare("demo", "server", [], answers, shown).run();
const setup = async () => {
  await ask(await read());
  await ask([], csv);
  await answer(await read(), ready);
  return read();
};

test("a reused id cannot pass with a previous answer", async () => {
  for (const change of [{ need: "JSON" }, { why: "reports" }, { to: "proxy" }]) {
    const shown = await setup();
    await ask(shown, { ...csv, ...change });
    await answer(shown, ready);
    const rows = await read();
    assert.equal(rows[0].answer, null);
    assert.equal(rows[0].seen, false);
    assert.equal(verdictOf([], rows)[0], "failed");
  }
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

test("a reply to a pending request cannot overwrite the answer to its replacement", async () => {
  await ask(await read());
  await ask([], csv);
  const pending = await read();
  const json = { ...csv, need: "JSON" };
  await ask(pending, json);
  await answer(await read(), { ...ready, note: "JSON ready" });
  await answer(pending, ready);
  assert.equal((await read())[0].answer.note, "JSON ready");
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
  assert.equal(coderResult(null, []).fields.requests, undefined);
  assert.equal(validate(schema, { ...done, requests: [] }), true);
  await ask(shown);
  assert.deepEqual(await read(), []);
});

test("ids are unique per asker and answers must identify one incoming request", async () => {
  const shown = await setup();
  const valid = (requests, answers) => validate(coderResult(epic("server"), shown), { ...done, requests, answers });
  for (const id of ["", " ", " export", "export "]) assert.match(valid([{ ...csv, id }]), /id/);
  for (const to of ["server", "clinet", "root", "client "])
    assert.match(valid([{ ...csv, to }]), /another repository with a task/);
  assert.equal(valid([{ ...csv, to: "client" }]), true);
  assert.match(valid([{ ...csv, to: "client" }, { ...csv, to: "proxy" }]), /unique/);
  assert.match(valid([], [ready, ready]), /once/);
  assert.match(valid([], [{ ...ready, from: "other" }]), /shown/);
  assert.match(validate(coderResult(epic("other"), shown), { ...done, requests: [], answers: [ready] }), /shown/);
  await declare("demo", "other", [csv], [], shown).run();
  const both = await read();
  const answers = [ready, { ...ready, from: "other", note: "second" }];
  assert.equal(validate(coderResult(epic("server"), both), { ...done, requests: [], answers }), true);
  await answer(both, ...answers);
  assert.deepEqual((await read()).map((q) => q.answer.note), ["CSV ready", "second"]);
});
