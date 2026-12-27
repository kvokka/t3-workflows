// A service on the network can fail for a moment, and a program asks GitHub for days. A command that only looks goes out again after each of these
// pauses, in milliseconds. One that writes doesn't, since its caller has to look first whether it arrived.
import { setTimeout as delay } from "node:timers/promises";

export const patience = { pauses: [1000, 5000] }; // a test sets shorter ones
const MOMENTARY = new RegExp([
  String.raw`\b(?:HTTP|status code:?|returned error:) ?(?:408|429|5\d\d)\b`, String.raw`\btime(?:d )?-?out\b`, String.raw`\bEOF\b`,
  "connection (?:reset|refused|closed)", "could(?:n't| not) (?:resolve host|connect)", "no such host", "network is unreachable", "error connecting to", "unexpected disconnect",
].join("|"), "i");
// The pause after the failure `said` of the attempt number `tries`, undefined where another one is of no use.
export const pauseAfter = (tries, said) => MOMENTARY.test(said) ? patience.pauses[tries - 1] : undefined;
// Runs `effect` once more after such a failure. It has to look first whether its write arrived, which GitHub can show late.
export const lookingAgain = (effect) => Effect.catch(effect, (cause) => cause?.tries > 1 || pauseAfter(1, cause?.message) === undefined ? Effect.fail(cause)
  : Effect.andThen(Effect.promise(() => delay(patience.pauses.at(-1))), effect));
export const attempts = (tries) => tries > 1 ? ` (after ${tries} attempts)` : "";
