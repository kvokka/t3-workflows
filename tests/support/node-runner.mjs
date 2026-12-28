// Plays the test runner of Node for a project whose CI uses it: what its reporter `spec` prints, as Node 26.15.1 did.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// The scheme of an address stands apart, or the link check takes this one for a link.
const reported = (tests, turn) => {
  // No two runs take the same time.
  const line = ({ name, fails }, i) => `${fails ? "✖" : "✔"} ${name} (${turn}.${395874 + i}ms)`;
  const failed = tests.filter(({ fails }) => fails);
  return [
    ...tests.map(line),
    `ℹ tests ${tests.length}`, "ℹ suites 0", `ℹ pass ${tests.length - failed.length}`, `ℹ fail ${failed.length}`,
    "ℹ cancelled 0", "ℹ skipped 0", "ℹ todo 0", `ℹ duration_ms ${35 + turn}.949396`,
    ...(failed.length ? ["", "✖ failing tests:"] : []),
    ...failed.flatMap((one, i) => ["", `test at ${one.file}:2:5`, line(one, i), "  Error: wrong", `      at TestContext.<anonymous> (${"file"}:///code/shop/${one.file}:2:49)`]),
    "",
  ].join("\n");
};
// The command that prints the next of these `runs` each time and fails with it. A run has its tests in their order, each `{ file, name, fails }`. `folder` counts them.
export const nodeRunner = (folder, runs) => {
  mkdirSync(folder);
  runs.forEach((tests, i) => writeFileSync(join(folder, String(i + 1)), reported(tests, i + 1)));
  return `cd '${folder}'; echo >>turns; turn=$(wc -l <turns); cat "$((turn))"; ! grep -q ✖ "$((turn))"`;
};
