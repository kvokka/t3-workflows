// A short report for a log: the failures whole, and the counts. A test that says nothing of the code counts as a failure to look into. That one is skipped or
// not written yet, or its file ran none or ended in the middle of one. A test that took longer than its budget fails as well, since Node can't stop it while
// it waits for a program of its own.
import { relative, resolve } from "node:path";
import { inspect } from "node:util";

const seconds = Number(process.env.TEST_SECONDS), named = !!process.env.TEST_NAME, files = JSON.parse(process.env.TEST_FILES).map((file) => resolve(file));
export default async function* report(source) {
  const failed = [];
  let passed = 0;
  let skipped = 0;
  const output = new Map(), whole = new Map();
  for await (const { type, data } of source) {
    const file = data.file && resolve(data.file), what = data.details?.type;
    if (type === "test:stdout" || type === "test:stderr") output.set(file, (output.get(file) ?? "") + data.message);
    if (type === "test:summary" && file) whole.set(file, data.counts.tests);
    if (type !== "test:pass" && type !== "test:fail") continue;
    const took = data.details.duration_ms / 1000;
    if (data.skip !== undefined || data.todo !== undefined) {
      skipped++;
      yield `${data.todo !== undefined ? "TODO" : "SKIPPED"} ${data.name}\n`;
      // Node reports a file without a test as a test with the name of that file.
    } else if (type === "test:pass" && (what === "suite" || resolve(data.name) === file)) continue;
    else if (type === "test:fail") {
      const { error } = data.details;
      failed.push(`FAILED ${file}:${data.line} ${data.name}\n${inspect(error.cause ?? error)}\n${output.get(file) ?? ""}`);
    } else if (took > seconds) failed.push(`FAILED ${file}:${data.line} ${data.name}\nIt took ${took.toFixed(1)} of its ${seconds} seconds\n`);
    else passed++;
  }
  // Node sums each file up at its end.
  for (const file of files) if (!whole.has(file) || (!named && !whole.get(file))) {
    skipped++;
    yield `${whole.has(file) ? "NO TEST in" : "NO END of"} ${relative("", file)}\n`;
  }
  for (const text of failed) yield `\n${text}\n`;
  yield `\n${passed} passed, ${failed.length} failed, ${skipped} skipped\n`;
  if (skipped || failed.length || !passed) process.exitCode = 1;
}
