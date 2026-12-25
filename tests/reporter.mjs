// A short report for a log: the failures whole, a skipped test as a failure to look into, and the counts.
import { inspect } from "node:util";

export default async function* report(source) {
  const failed = [];
  let passed = 0;
  let skipped = 0;
  const output = new Map();
  for await (const { type, data } of source) {
    if (type === "test:stdout" || type === "test:stderr") output.set(data.file, (output.get(data.file) ?? "") + data.message);
    else if (type === "test:pass" && data.skip !== undefined) {
      skipped++;
      yield `SKIPPED ${data.name}\n`;
    } else if (type === "test:pass" && data.nesting === 0) passed++;
    else if (type === "test:fail") {
      const { error } = data.details;
      failed.push(`FAILED ${data.file}:${data.line} ${data.name}\n${inspect(error.cause ?? error)}\n${output.get(data.file) ?? ""}`);
    }
  }
  for (const text of failed) yield `\n${text}\n`;
  yield `\n${passed} passed, ${failed.length} failed, ${skipped} skipped\n`;
  if (skipped) process.exitCode = 1;
}
