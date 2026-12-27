// Fails for a source file of over 500 lines. ESLint counts those in JavaScript.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const MOST = 500;
const files = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", "*.py", "*.sh", "tests/trial/bin/*"], { encoding: "utf8" }).split("\0").filter(Boolean);
for (const file of files) {
  const lines = readFileSync(file, "utf8").replace(/\n$/, "").split("\n").length;
  if (lines <= MOST) continue;
  console.error(`${file} has ${lines} lines, and ${MOST} is the most`);
  process.exitCode = 1;
}
