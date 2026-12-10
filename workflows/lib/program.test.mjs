// That program.mjs and its modules load and build the workflow, the keys a program reads its milestones from
// and the branch each is built on (lib/program-keys.mjs) and the quoting of a test's name for the shell (lib/program-stack.mjs), without T3:
// `node lib/program.test.mjs`.
import assert from "node:assert/strict";
import "./test-runtime.mjs";

const { attemptOf, branchOf } = await import("./program-keys.mjs");
assert.ok((await import("../program.mjs")).default);

assert.deepEqual(attemptOf("3d52c6a8/m19"), { n: 19, attempt: 1, qa: 0 });
assert.deepEqual(attemptOf("3d52c6a8/m19.2"), { n: 19, attempt: 2, qa: 0 });
assert.deepEqual(attemptOf("3d52c6a8/m19.2/qa1"), { n: 19, attempt: 2, qa: 1 });
assert.deepEqual(attemptOf("3d52c6a8/m7.12"), { n: 7, attempt: 12, qa: 0 });
assert.throws(() => attemptOf("3d52c6a8/loop/root"));
const built = (workflow, key) => branchOf({ workflow, id: "0c218ef5da7ff982", key });
assert.equal(built("epic", "p/m19"), "epic/0c218ef5");
assert.equal(built("review-loop", "p/m19"), "milestone/p-m19");
assert.equal(built("review-loop", "p/m19.2/qa1"), "milestone/p-m19-2");
const { quoted } = await import("./program-stack.mjs");
assert.equal(quoted("deploy_gcp"), "'deploy_gcp'");
assert.equal(quoted("a'; rm -rf ~ #"), `'a'\\''; rm -rf ~ #'`);
console.log("ok");
