// The address of a run in T3, and what a public text says of a failure: its class and that address.
import { readFileSync } from "node:fs";
import { t3Path } from "./files.mjs";

// T3 records the address it listens at. The owner may open it at another one (`owner.t3_url` of the settings), which a
// run gives here once it has read its settings, again after each restart.
const addresses = new Map();
export const openAt = (runId, url) => { if (url) addresses.set(runId, url.replace(/\/+$/, "")); };
export const forgetAddress = (runId) => addresses.delete(runId);
const listening = () => {
  try {
    return JSON.parse(readFileSync(t3Path("userdata/server-runtime.json"), "utf8")).origin;
  } catch (cause) {
    if (cause.code !== "ENOENT") throw cause;
    return "http://127.0.0.1:3773"; // T3's own default, for a run outside a server
  }
};

// A run that links to another one gives itself as `reader`: the other has ended, and its own address went with it.
export const runLink = (runId, label, reader = runId) =>
  `[${label}](${addresses.get(reader) ?? listening()}/workflows?run=${encodeURIComponent(runId)})`;

// Failure details belong to the journal. Public reports name the failing step and how to inspect it.
export const publicStep = (runId, name, kind, reader) => `${kind}. Inspect ${runLink(runId, name, reader)} in T3.`;

export const cancellation = (end, private_) => private_
  ? end.reason ?? "No reason was given."
  : publicStep(end.id, "onEnd", "Cancellation recorded");
