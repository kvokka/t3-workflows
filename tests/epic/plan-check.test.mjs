import assert from "node:assert/strict";
import { test } from "node:test";
import "../support/runtime.mjs";
const { planErrors } = await import("../../workflows/src/epic/plan-check.mjs");

const plan = {
  title: "Feature",
  criteria: ["It works"],
  repos: [{ repo: "api", task: "Serve", done: "Serves", rules: ["auth"] }, { repo: "web", task: "Use", done: "Uses", rules: [] }],
  seams: [{ provider: "api", consumers: ["web"], need: "Data" }],
};
const check = (draft) => planErrors(draft, ["api", "web", "other"], ["auth"]);

test("a plan with one task per repository and a title of at most 70 characters has no errors", () => {
  assert.deepEqual(check(plan), []);
  assert.deepEqual(check({ ...plan, title: "x".repeat(70) }), []);
});

test("a title that is too long and a blank criterion are named together", () => {
  assert.match(check({ ...plan, title: "x".repeat(71), criteria: [" "] }).join("; "), /title.*criteria/);
});

test("a repository gets one task, complete, and every repository of a seam has one", () => {
  assert.match(check({ ...plan, repos: [...plan.repos, plan.repos[0]] }).join("; "), /more than one task for api/);
  assert.match(check({ ...plan, repos: [{ ...plan.repos[0], done: " " }] }).join("; "), /non-empty task and done.*web.*no task/);
});

test("a seam needs a provider, other consumers named once and a need", () => {
  for (const seam of [
    { provider: "api", consumers: [], need: "Data" },
    { provider: "api", consumers: ["api"], need: "Data" },
    { provider: "api", consumers: ["web", "web"], need: "Data" },
    { provider: "api", consumers: ["web"], need: " " },
  ]) assert.match(check({ ...plan, seams: [seam] }).join("; "), /each seam needs/);
});

test("a seam names only repositories of the map, and a task only topics of the rules", () => {
  assert.match(check({ ...plan, seams: [{ provider: "other", consumers: ["missing"], need: "Data" }] }).join("; "), /no repository missing.*other, missing.*no task/);
  assert.match(check({ ...plan, repos: [{ ...plan.repos[0], rules: ["missing"] }] }).join("; "), /no topic of rules missing/);
});
