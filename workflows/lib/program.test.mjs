// That program.mjs and its modules load and build the workflow, the keys a program reads its milestones from
// and the branch each is built on (lib/program-keys.mjs) and the quoting of a test's name for the shell (lib/program-stand.mjs), without T3:
// `node lib/program.test.mjs`.
import assert from "node:assert/strict";

// The module only builds its schemas and its workflow from T3's globals at import.
const any = new Proxy(function () {}, { get: () => any, apply: () => any });
Object.assign(globalThis, { Schema: any, Effect: any, T3: any, Option: any });
const { attemptOf, branchOf, latestOf, newestFirst } = await import("./program-keys.mjs");
assert.ok((await import("../program.mjs")).default);

assert.deepEqual(attemptOf("3d52c6a8/m19"), { n: 19, attempt: 1, qa: 0 });
assert.deepEqual(attemptOf("3d52c6a8/m19.2"), { n: 19, attempt: 2, qa: 0 });
assert.deepEqual(attemptOf("3d52c6a8/m19.2/qa1"), { n: 19, attempt: 2, qa: 1 });
assert.deepEqual(attemptOf("3d52c6a8/m7.12"), { n: 7, attempt: 12, qa: 0 });
assert.throws(() => attemptOf("3d52c6a8/loop/root"));
const runs = [{ key: "3d52c6a8/m22" }, { key: "3d52c6a8/m23.2" }, { key: "3d52c6a8/m23" }];
assert.equal(latestOf(runs), runs[1]);
assert.equal(latestOf(runs.slice(0, 1)), runs[0]);
const reworked = [{ key: "3d52c6a8/m23" }, { key: "3d52c6a8/m23/qa2" }, { key: "3d52c6a8/m23/qa1" }];
assert.equal(latestOf(reworked), reworked[1]);
assert.equal(latestOf([...reworked, { key: "3d52c6a8/m23.2" }]).key, "3d52c6a8/m23.2");
assert.equal(latestOf([]), null);
// An attempt a loop built after one an epic built comes first, whichever workflow's runs are listed first.
assert.deepEqual(newestFirst([{ key: "p/m1" }, { key: "p/m2" }, { key: "p/m1.2/qa1" }, { key: "p/m1.2" }]).map((r) => r.key), ["p/m2", "p/m1.2/qa1", "p/m1.2", "p/m1"]);
const built = (workflow, key) => branchOf({ workflow, id: "0c218ef5da7ff982", key });
assert.equal(built("epic", "p/m19"), "epic/0c218ef5");
assert.equal(built("review-loop", "p/m19"), "milestone/p-m19");
assert.equal(built("review-loop", "p/m19.2/qa1"), "milestone/p-m19-2");
const { quoted } = await import("./program-stand.mjs");
assert.equal(quoted("deploy_gcp"), "'deploy_gcp'");
assert.equal(quoted("a'; rm -rf ~ #"), `'a'\\''; rm -rf ~ #'`);
console.log("ok");
