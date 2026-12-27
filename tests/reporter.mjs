// A short report for a log: the failures whole, and the counts. A test that says nothing of the code counts as a failure to look into: one that is skipped or
// not written yet, and a file without any. So does one that took longer than its budget, since Node can't stop it while it waits for a program of its own.
import { resolve } from "node:path";
import { inspect } from "node:util";

const seconds = Number(process.env.TEST_SECONDS), named = !!process.env.TEST_NAME;
export default async function* report(source) {
  const failed = [];
  let passed = 0;
  let skipped = 0;
  const output = new Map();
  for await (const { type, data } of source) {
    if (type === "test:stdout" || type === "test:stderr") output.set(data.file, (output.get(data.file) ?? "") + data.message);
    if (type !== "test:pass" && type !== "test:fail") continue;
    const took = data.details.duration_ms / 1000;
    // Node reports a file without a test as a test with the name of that file.
    const empty = type === "test:pass" && data.nesting === 0 && resolve(data.name) === data.file;
    if (empty && named) continue;
    if (data.skip !== undefined || data.todo !== undefined || empty) {
      skipped++;
      yield `${empty ? "NO TEST in" : data.todo !== undefined ? "TODO" : "SKIPPED"} ${data.name}\n`;
    } else if (type === "test:fail") {
      const { error } = data.details;
      failed.push(`FAILED ${data.file}:${data.line} ${data.name}\n${inspect(error.cause ?? error)}\n${output.get(data.file) ?? ""}`);
    } else if (data.nesting === 0 && took > seconds) failed.push(`FAILED ${data.file}:${data.line} ${data.name}\nIt took ${took.toFixed(1)} of its ${seconds} seconds\n`);
    else if (data.nesting === 0) passed++;
  }
  for (const text of failed) yield `\n${text}\n`;
  yield `\n${passed} passed, ${failed.length} failed, ${skipped} skipped\n`;
  if (skipped || failed.length || !passed) process.exitCode = 1;
}
