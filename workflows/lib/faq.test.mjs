// The counting of lib/faq.mjs, without T3: `node lib/faq.test.mjs`.
import assert from "node:assert/strict";

// The module only builds its schemas from T3's globals at import.
const any = new Proxy(function () {}, { get: () => any, apply: () => any });
Object.assign(globalThis, { Schema: any, Effect: any, T3: any, Option: any });
const { settle } = await import("./faq.mjs");

const report = (run, cost) => ({ run, fact: "x", cost });
const one = (id, relation = "same", text = "t", reports = [1]) => ({ facts: [{ id, reports, relation, text }] });
const idle = (ledger, runs) => Array.from({ length: runs }).reduce((l) => settle(l, [], null), ledger);
let l = { clock: 0, next: 1, facts: [] };

// Two reports of one run are one vote; a second run at `round` makes the line.
l = settle(l, [report("a", "round"), report("a", "minutes")], one(0, "same", "trap", [1, 2]));
assert.deepEqual([l.facts[0].state, l.facts[0].points, l.facts[0].id], ["candidate", 4, 1]);
l = settle(l, [report("b", "round")], one(1));
assert.deepEqual([l.facts[0].state, l.facts[0].life, l.facts[0].text], ["shown", 20, "trap"]);

// A report of a shown line adds nothing; the line retires after its life, and one report brings it back for twice it.
l = settle(l, [report("c", "round")], one(1));
assert.equal(l.facts[0].points, 8);
l = idle(l, 20);
assert.equal(l.facts[0].state, "retired");
l = settle(l, [report("d", "seconds")], one(1, "refines", "trap, better"));
assert.deepEqual([l.facts[0].state, l.facts[0].life, l.facts[0].text], ["shown", 40, "trap, better"]);

// A contradiction starts the fact again; a silent candidate is forgotten, and so is a retired line nobody falls into.
l = settle(l, [report("e", "minutes")], one(1, "contradicts", "the opposite"));
assert.deepEqual([l.facts[0].state, l.facts[0].points, l.facts[0].text], ["candidate", 2, "the opposite"]);
assert.equal(idle(l, 20).facts.length, 0);
const shown = { clock: 0, next: 2, facts: [{ id: 1, text: "t", state: "shown", cost: "seconds", points: 8, at: 0, life: 5 }] };
assert.equal(idle(shown, 5).facts[0].state, "retired");
assert.equal(idle(shown, 5 + 10).facts.length, 0);

// A cheap trap needs eight runs; reports no judge sorted count for nothing.
let cheap = { clock: 0, next: 1, facts: [] };
for (let n = 0; n < 8; n++) {
  assert.notEqual(cheap.facts[0]?.state, "shown");
  cheap = settle(cheap, [report(`r${n}`, "seconds")], one(n === 0 ? 0 : 1));
}
assert.equal(cheap.facts[0].state, "shown");
assert.equal(settle({ clock: 0, next: 1, facts: [] }, [report("a", "round")], null).facts.length, 0);
console.log("ok");
