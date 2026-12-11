// The text a step's result is stored and shown as, and that it is read back as it was (lib/step.mjs):
// `node lib/step.test.mjs`.
import assert from "node:assert/strict";
import "./test-runtime.mjs";

const { fromText, toText } = await import("./step.mjs");

assert.equal(
  toText({ outcome: "passed: 9/10", body: "# A\n\n  b", repos: [{ repo: "root", pull: null }, { repo: "web", pull: 3 }], log: [] }),
  ["outcome: passed: 9/10", "body: |", "  # A", "  ", "    b", "repos:", "  - repo: root", "    pull: null", "  - repo: web", "    pull: 3", "log: []"].join("\n"),
);

const texts = ["", " ", "a", " a", "a ", "|", "-", "- a", "a: b", "a:", '"a"', '"a": b', "5", "true", "null", "[]", "{}", "a\nb", "\n", "a\n", "\n- a\n  b: c\n\n", "|\n|", "é: ж", "a\r\nb", "\t", "# a", "https://o/name"];
const values = [...texts, 0, -1.5, true, false, null, [], {}, [[]], [["a", ["- b"]], {}], { a: { b: { c: "d\ne" } } }];
for (const value of [...values, values, ...values.map((v) => [v, v]), ...values.map((v) => ({ a: v, b: v })), Object.fromEntries(texts.map((t, i) => [t, values[i]]))])
  assert.deepEqual(fromText(toText(value)), value, toText(value));
