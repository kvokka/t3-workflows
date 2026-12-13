// The repositories whose issues take commands (github-comment.mjs), each with its root checkout, a T3 project. A new
// one gets its webhook from lib/connect-hooks.mjs.
import { homedir } from "node:os";
import { join } from "node:path";

export const ROOTS = new Map([["umum-ai/sandcastle", join(homedir(), "proj/work/sandcastle")]]);
// Only these GitHub logins can issue commands and direct a program in prose.
export const OWNERS = ["kvokka"];
