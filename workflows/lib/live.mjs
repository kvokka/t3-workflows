// A step that runs a script for minutes, with what the script prints shown on the run's page while it runs: T3 shows
// nothing of a step until it ends. Once a minute the lines printed since go into a step of their own,
// `<name>/out-<n>`, which takes no time: T3 folds those that follow each other into one row.
import { createReadStream } from "node:fs";
import { buffer } from "node:stream/consumers";
import { setTimeout as delay } from "node:timers/promises";
import { stripVTControlCharacters } from "node:util";

const { step } = T3;
const S = Schema;

const EVERY = 60_000; // ms between two looks at what was printed
const SHOWN = 8000; // characters of one look, its end

// `step(name, options, body(prints))`, followed. The body gives `prints` each file its script writes to; what a file
// must keep to itself (a login) is not given. `every` is the test's.
export const live = (name, options, body, every = EVERY) =>
  Effect.gen(function* () {
    const read = new Map(); // a file -> the bytes of it already shown
    const over = Promise.withResolvers();
    // The whole lines printed since the last look, once there are some; null when the step is over.
    const printed = async () => {
      for (;;) {
        if (await Promise.race([over.promise, delay(every, false, { ref: false })])) return null;
        let text = "";
        for (const [path, start] of read) {
          const bytes = await buffer(createReadStream(path, { start })).catch((cause) => {
            // The script has not begun, or it ended just now and its file is gone.
            if (cause.code !== "ENOENT") throw cause;
            return Buffer.alloc(0);
          });
          const end = bytes.lastIndexOf("\n") + 1;
          read.set(path, start + end);
          text += bytes.toString("utf8", 0, end);
        }
        text = stripVTControlCharacters(text).trim();
        if (text) return text.length > SHOWN ? `…\n${text.slice(-SHOWN)}` : text;
      }
    };
    // The looks are no steps, only what they found is: after a restart of T3 the script runs anew, and a step of the
    // time before gives back its old text, so the new one goes to the next free name.
    const follow = Effect.gen(function* () {
      for (let n = 1, text; (text = yield* Effect.promise(printed)) !== null; )
        while ((yield* step(`${name}/out-${n++}`, { returns: S.String }, Effect.succeed(text))) !== text);
    });
    const ran = Effect.ensuring(step(name, options, body((path) => read.set(path, 0))), Effect.sync(() => over.resolve(true)));
    const [result] = yield* Effect.all([ran, follow], { concurrency: "unbounded" });
    return result;
  });
