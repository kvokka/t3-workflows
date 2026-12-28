// The roles that `/t3 resume` starts a new run with: checked while the command can still answer, as the run would check
// them in its first step.
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { at, did, made, on, removeFiles, replies, save, scene, stage, startedWith } from "../support/commands.mjs";
import { catalogs } from "../support/catalogs.mjs";
import "../support/runtime.mjs";

after(removeFiles);
const id = "a1b2c3d4";
const ended = async (input = { goal: "Sell shirts" }) => {
  scene(at(made(`Goal.\n\n<!-- t3 program ${id} -->`)));
  stage.issue.comments.nodes.push(await save("program", id, input, "aa"));
};
const refused = async (change) => {
  await on(change ? `/t3 resume ${JSON.stringify(change)}` : "/t3 resume");
  assert.match(replies()[0], /Cannot restore the settings of `a1b2c3d4`/);
  assert.deepEqual(did(), ["seen", "reply"]);
};

test("a change to a model or an effort that no instance offers starts nothing, for each role and reviewer", async () => {
  await ended();
  for (const change of [
    { roles: { coder: { model: "no-such-model" } } }, { roles: { reviewer: { model: "claude-made-up" } } },
    { roles: { qa: { model: "gpt-6-luna", effort: "ultra" } } }, { planReviewers: [{}, { model: "claude-made-up" }] },
  ]) await refused(change);
  const change = { roles: { qa: { model: "gpt-6-luna", effort: "max" } }, planReviewers: [{ model: "claude-sonnet-5-6" }] };
  await on(`/t3 resume ${JSON.stringify(change)}`);
  assert.deepEqual([startedWith().roles, startedWith().planReviewers], [change.roles, change.planReviewers]);
});

test("a saved input whose model is gone since is refused as well, and another choice in the comment lets it go on", async (t) => {
  const { codex } = catalogs;
  t.after(() => { catalogs.codex = codex; });
  await ended({ goal: "Sell shirts", roles: { coder: { model: "gpt-6-luna" } } });
  catalogs.codex = { ...codex, models: codex.models.filter(({ slug }) => slug !== "gpt-6-luna") };
  await refused();
  await on('/t3 resume {"roles":{"coder":{"model":"gpt-6.1-terra"}}}');
  assert.equal(startedWith().roles.coder.model, "gpt-6.1-terra");
});
