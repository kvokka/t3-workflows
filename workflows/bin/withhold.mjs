#!/usr/bin/env -S bun --config=/dev/null --no-env-file
// Writes what a script printed to files without the secrets it had.
//
//   bin/withhold.mjs <variable>[,<variable>…] <descriptor>:<file>…
//
// The variables of the environment have the secrets, so none stands in an argument. The shell that ran the script calls this
// (src/engine/exec.mjs), also after the end of the T3 server. It holds the output open in files without a name, which go with it.
import { createReadStream, fstatSync } from "node:fs";
import { Readable } from "node:stream";
import { withhold } from "../src/engine/secrets.mjs";

const [names, ...outputs] = process.argv.slice(2);
const secrets = names.split(",").map((name) => process.env[name]);
// One of them can fail, such as on a full disk. The run says then that its text is lost, and has the other one.
const written = await Promise.allSettled(outputs.map((output) => {
  const [, fd, file] = /^(\d+):(.+)$/s.exec(output);
  // A service that the script left can print faster than this reads.
  const { size } = fstatSync(Number(fd));
  return withhold(size ? createReadStream("", { fd: Number(fd), start: 0, end: size - 1 }) : Readable.from([]), file, secrets);
}));
if (written.some(({ status }) => status === "rejected")) process.exitCode = 1;
