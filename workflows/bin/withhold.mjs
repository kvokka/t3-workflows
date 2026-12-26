// Takes secrets out of files that a program has written.
//
//   node bin/withhold.mjs <variable>[,<variable>…] <file>…
//
// The variables of the environment have the secrets, so none stands in an argument. The shell that ran the program calls this
// (src/engine/exec.mjs). It also outlives the T3 server, which cannot clean up any more then. A file that does not become
// clean goes.
import { rm } from "node:fs/promises";
import { withhold } from "../src/engine/secrets.mjs";

const [names, ...files] = process.argv.slice(2);
const secrets = names.split(",").map((name) => process.env[name]);
for (const file of files) await withhold(file, secrets).catch(async (cause) => {
  if (cause.code !== "ENOENT") process.exitCode = 1;
  await rm(file, { force: true });
});
