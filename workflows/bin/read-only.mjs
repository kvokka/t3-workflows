#!/usr/bin/env -S bun --config=/dev/null --no-env-file
// The hook that keeps a session that only reads from changing anything. Claude Code and Codex call it before each use of
// a tool (`PreToolUse`), also for the helpers of the session. It lets the tools through that read and refuses the rest at
// once. So no session waits for a permission nobody is there to give.
//
//   bin/read-only.mjs --always   for Claude Code, which finds the hook in the copy the session reads
//   bin/read-only.mjs            for Codex, where a person installs it for all sessions. It acts in such a copy alone.
//
// Both start it by its path, for the options in the first line: without them the project under review could change the hook.
// It reads the call as JSON from standard input and answers with JSON. Exit code 2 refuses a call it cannot read.
import { text } from "node:stream/consumers";
import { inReading } from "../src/engine/files.mjs";
import { refusalOf } from "../src/sessions/reading-rules.mjs";

// What a shell command is run with: git takes no lock and opens no pager, which would take commands of its own.
const SETTLED = "export GIT_OPTIONAL_LOCKS=0 GIT_PAGER=cat PAGER=cat; ";

const answer = (permissionDecision, fields) =>
  console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision, ...fields } }));

try {
  const { cwd, tool_name: tool, tool_input: input } = JSON.parse(await text(process.stdin));
  if (process.argv.includes("--always") || inReading(cwd)) {
    const refusal = refusalOf(tool, input);
    if (refusal) answer("deny", { permissionDecisionReason: refusal });
    else answer("allow", tool === "Bash" ? { updatedInput: { ...input, command: SETTLED + input.command } } : {});
  }
} catch (error) {
  console.error(`This session only reads, and its hook cannot tell what this call does: ${error.message}`);
  process.exitCode = 2;
}
