import assert from "node:assert/strict";
import "./test-runtime.mjs";
const { planErrors } = await import("./epic-plan-check.mjs");

const plan = {
  title: "Feature",
  criteria: ["It works"],
  repos: [{ repo: "api", task: "Serve", done: "Serves", rules: ["auth"] }, { repo: "web", task: "Use", done: "Uses", rules: [] }],
  seams: [{ provider: "api", consumers: ["web"], need: "Data" }],
};
const check = (draft) => planErrors(draft, ["api", "web", "other"], ["auth"]);
assert.deepEqual(check(plan), []);
assert.deepEqual(check({ ...plan, title: "x".repeat(70) }), []);
assert.match(check({ ...plan, title: "x".repeat(71), criteria: [" "] }).join("; "), /title.*criteria/);
assert.match(check({ ...plan, repos: [...plan.repos, plan.repos[0]] }).join("; "), /more than one task for api/);
assert.match(check({ ...plan, repos: [{ ...plan.repos[0], done: " " }] }).join("; "), /non-empty task and done.*web.*no task/);
for (const seam of [
  { provider: "api", consumers: [], need: "Data" },
  { provider: "api", consumers: ["api"], need: "Data" },
  { provider: "api", consumers: ["web", "web"], need: "Data" },
  { provider: "api", consumers: ["web"], need: " " },
]) assert.match(check({ ...plan, seams: [seam] }).join("; "), /each seam needs/);
assert.match(check({ ...plan, seams: [{ provider: "other", consumers: ["missing"], need: "Data" }] }).join("; "), /no repository missing.*other, missing.*no task/);
assert.match(check({ ...plan, repos: [{ ...plan.repos[0], rules: ["missing"] }] }).join("; "), /no topic of rules missing/);
console.log("ok");
