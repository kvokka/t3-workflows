// A step that runs a script for minutes, with what the script prints shown on the run's page while it runs: T3 shows
// nothing of a step until it ends. Once a minute the lines printed since go into a step of their own,
// `<name>/out-<n>`, which takes no time: T3 folds those that follow each other into one row.
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { buffer } from "node:stream/consumers";
import { setTimeout as delay } from "node:timers/promises";
import { stripVTControlCharacters } from "node:util";
import { step } from "./step.mjs";

const S = Schema;

const EVERY = 60_000; // ms between two looks at what was printed
const SHOWN = 8000; // characters of one look, its end
const READ = 64 << 10; // bytes read of a file in one look, its end: they hold SHOWN characters of any script

// `step(name, options, body(prints))`, followed. The body gives `prints` each file its script writes to; what a file
// must keep to itself (a login) is not given. `every` is the test's.
export const live = (name, options, body, every = EVERY) =>
  Effect.gen(function* () {
    const read = new Map(); // a file -> the bytes of it already shown
    const over = Promise.withResolvers();
    let titles = "";
    // The whole lines printed since the last look, once there are some; null when the step is over and all is shown. A
    // log that outlives its script is read to its end; of one that does not, the step's own result holds the end.
    const printed = async () => {
      for (;;) {
        const last = await Promise.race([over.promise, delay(every, false, { ref: false })]);
        let text = titles;
        titles = "";
        for (const [path, from] of read) {
          let start = from;
          let bytes;
          try {
            const { size } = await stat(path);
            if (size === from) continue;
            start = Math.max(from, size - READ);
            bytes = await buffer(createReadStream(path, { start, end: size - 1 }));
          } catch (cause) {
            // The script has not begun, or it ended and its file is gone.
            if (cause.code !== "ENOENT") throw cause;
            continue;
          }
          const end = last ? bytes.length : bytes.lastIndexOf("\n") + 1;
          read.set(path, start + end);
          text += bytes.toString("utf8", 0, end);
        }
        text = stripVTControlCharacters(text).trim();
        if (text) return text.length > SHOWN ? `…\n${text.slice(-SHOWN)}` : text;
        if (last) return null;
      }
    };
    // The looks are no steps, only what they found is: after a restart of T3 the script runs anew, and a step of the
    // time before gives back its old text, so the new one goes to the next free name.
    const follow = Effect.gen(function* () {
      for (let n = 1, text; (text = yield* Effect.promise(printed)) !== null; )
        while ((yield* step(`${name}/out-${n++}`, { returns: S.String }, Effect.succeed(text))) !== text);
    });
    const report = (line) => { titles = (titles + line + "\n").slice(-READ); };
    const ran = Effect.ensuring(step(name, options, body((path) => read.set(path, 0), report)), Effect.sync(() => over.resolve(true)));
    const [result] = yield* Effect.all([ran, follow], { concurrency: "unbounded" });
    return result;
  });
