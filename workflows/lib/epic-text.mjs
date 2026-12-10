// The lists in an epic's briefs and reports.
import { bullets } from "./shell.mjs";

// The groups of a report to the owner, each led by one sign.
export const needs = (owner) => (owner.length > 0 ? `🙋 **Needs the owner**\n\n${bullets(owner)}\n\n` : "");
export const seamFiles = (files) => bullets(files.map((file) => `\`${file}\``));
export const seamLines = (seams) =>
  bullets(seams.map((s) => `\`${s.provider}\` serves ${s.consumers.map((c) => `\`${c}\``).join(", ")}: ${s.need}`)) || "(none)";
