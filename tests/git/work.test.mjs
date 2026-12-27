// Which uncommitted work later commits have: the text of the index and that of the folder, each as it was.
import assert from "node:assert/strict";
import { chmodSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import { sandbox } from "../support/repos.mjs";
import { git } from "../support/runtime.mjs";

const { tree, vanished } = await import("../../workflows/src/git/tree.mjs");
const { repo, cleanup } = sandbox("work");
after(cleanup);
const part = repo("part");
let repos = 0;
// A repository in which `leave` left something uncommitted, `left`. `goneBy(change)`: what of that work is gone
// after a change of a person.
const scene = async (leave) => {
  const path = repo(`shop-${++repos}`, { files: { f: "one\ntwo\nthree\nfour\n", other: "other\n" } });
  const s = {
    path, at: (name) => join(path, name),
    run: (...args) => git(path, ...args),
    put: (name, text) => writeFileSync(join(path, name), text),
    save: (...args) => git(path, "commit", "-qm", "feat: save", ...args),
    // The index has the text `one`, and the folder the text `other`.
    halves: (name, one, other) => { s.put(name, one); git(path, "add", name); s.put(name, other); },
  };
  await leave(s);
  const left = await tree(path).run();
  return { left: left.work.map((one) => one.slice(17)).sort().join(), goneBy: async (change) => { await change(s); return vanished(path, await tree(path).run(), left, "main").run(); } };
};
const BASE = "one\ntwo\nthree\nfour\n";
const both = (name) => ({ run, save }) => { save(); run("add", name); save(); };
const first = (name) => ({ run, save }) => { save(); run("restore", name); };
const all = ({ save }) => save("-a");
// The commit of a merge has the work, and neither side.
const merge = (s) => {
  s.run("stash", "-q"); s.run("switch", "-qc", "side"); s.save("--allow-empty"); s.run("switch", "-q", "main");
  s.run("merge", "-q", "--no-ff", "--no-commit", "side"); s.run("stash", "apply", "-q"); all(s);
};

for (const [left, leave, ends] of [
  ["MM f", ({ halves }) => halves("f", `${BASE}five\n`, `${BASE}five\nsix\n`), {
    "both, one after the other": [both("f"), []], "the first, with the other still there": [({ save }) => save(), []], "the first alone": [first("f"), ["f"]], "the second alone": [all, ["f"]],
    "both, and then of another name": [(s) => { both("f")(s); s.run("mv", "f", "list"); s.save(); }, []],
    "both and a later edit": [(s) => { both("f")(s); s.put("f", "later\n"); all(s); }, []],
  }],
  ["AM new", ({ halves }) => halves("new", "first\n", "second\n"), { "both, one after the other": [both("new"), []], "the first alone": [first("new"), ["new"]], "the second alone": [({ run, save }) => { run("add", "new"); save(); }, ["new"]] }],
  ["AD new", (s) => { s.put("new", "first\n"); s.run("add", "new"); rmSync(s.at("new")); }, {
    "nothing, with the file back": [({ run }) => run("restore", "new"), []], "nothing, with another text in both": [(s) => { s.put("new", "second\n"); s.run("add", "new"); }, ["new"]],
    "nothing, with the file out of the index": [({ run }) => run("rm", "-q", "--cached", "new"), ["new"]],
  }],
  ["MM f", ({ halves }) => halves("f", `${BASE}five\n`, `${BASE}five\nsix\n`), {
    "the second, with the first back in the folder": [(s) => { all(s); s.put("f", `${BASE}five\n`); }, []],
    "the second, with another text in the folder": [(s) => { all(s); s.put("f", "another\n"); }, ["f"]],
  }],
  ["MM f", ({ put, run, save, halves }) => { put(".gitattributes", "f text eol=crlf\n"); run("add", "."); save(); halves("f", "first\r\n", "second\r\n"); }, {
    "the second, with the first back in the folder": [(s) => { all(s); s.put("f", "first\r\n"); }, []],
  }],
  ["AM new", ({ halves }) => halves("new", "first\n", "second\n"), { "the second, with the first back in the folder": [(s) => { all(s); s.put("new", "first\n"); }, []] }],
  // Git calls a file unchanged whose ends of lines it would write in another way.
  [".M .gitattributes,?? new", ({ put, run, save }) => { put(".gitattributes", "\n"); run("add", "."); save(); put(".gitattributes", "new text eol=lf\n"); put("new", "text\r\n"); }, { "the file": [({ run, save }) => { run("add", "."); save(); }, []] }],
  ["MM f", ({ halves }) => halves("f", `${BASE}five\n`, `${BASE}five\nsix\n`), { "nothing, with the second alone in the index": [({ run }) => run("add", "f"), ["f"]], "nothing, with the first in both": [({ run }) => run("restore", "f"), ["f"]] }],
  ["MD f", (s) => { s.put("f", "first\n"); s.run("add", "f"); rmSync(s.at("f")); }, { "the first alone": [first("f"), []], "the deletion alone": [all, ["f"]] }],
  ["AM new,D. f", ({ run, put }) => { run("mv", "f", "new"); put("new", `${BASE}five\n`); }, { "all, whose first half is the old file": [all, []], "the new name alone": [first("new"), ["new"]] }],
  ["AM new,D. f", ({ run, halves }) => { run("mv", "f", "new"); halves("new", `${BASE}five\n`, `${BASE}five\nsix\n`); }, { "both, one after the other": [both("new"), []], "the second alone": [all, ["new"]] }],
  ["AM new,D. f", ({ run, halves }) => { run("mv", "f", "new"); halves("new", `${BASE}five\n`, BASE); }, { "the first alone, where the other is the old file": [first("new"), []] }],
  ["A. copy,M. f", ({ run, put }) => { run("config", "status.renames", "copies"); put("copy", BASE); put("f", `${BASE}five\n`); run("add", "."); }, { "both": [({ save }) => save(), []] }],
  [".D f", ({ at }) => rmSync(at("f")), { "the deletion": [all, []] }],
  ["D. f", ({ run }) => run("rm", "-q", "f"), { "the deletion": [({ save }) => save(), []], "another file there": [(s) => { s.put("f", "another\n"); s.run("add", "f"); s.save(); }, []] }],
  ["A. new,D. f", ({ run }) => run("mv", "f", "new"), { "the new name": [({ save }) => save(), []] }],
  // Git takes no name with this from a list of names.
  ...["two\nlines", "line\r"].map((name) => [`A. ${name}`, ({ run, put }) => { put(name, "text\n"); run("add", "."); }, { "the file, and then of its removal": [({ run, save }) => { save(); run("rm", "-q", name); save(); }, []] }]),
  [".M f", ({ put }) => put("f", "edited\n"), {
    "the edit": [all, []], "the edit, and then of its reversal": [(s) => { all(s); s.run("revert", "--no-edit", "HEAD"); }, []],
    "another edit": [(s) => { s.put("f", "another\n"); all(s); }, ["f"]], "the edit and another one": [(s) => { all(s); s.put("f", "another\n"); all(s); }, []],
    "the edit in a merge": [merge, []], "the edit in a merge, and another one": [(s) => { merge(s); s.put("f", "another\n"); all(s); }, []],
    "the edit on a side whose files a merge left out, and another one": [(s) => {
      s.run("switch", "-qc", "side"); all(s); s.run("switch", "-q", "main"); s.save("--allow-empty"); s.run("merge", "-q", "-s", "ours", "side"); s.put("f", "another\n"); all(s);
    }, []],
  }],
  ["M. f", ({ put, run }) => { put("f", "edited\n"); run("add", "f"); }, { "the edit": [({ save }) => save(), []], "another edit": [(s) => { s.put("f", "another\n"); all(s); }, ["f"]] }],
  ["?? new", ({ put }) => put("new", "text\n"), { "the file": [({ run, save }) => { run("add", "new"); save(); }, []], "another text": [({ run, save, put }) => { put("new", "another\n"); run("add", "new"); save(); }, ["new"]],
    "the file, and then of its removal": [({ run, save }) => { run("add", "new"); save(); run("rm", "-q", "new"); save(); }, []] }],
  [".A new", ({ put, run }) => { put("new", "text\n"); run("add", "-N", "new"); }, { "the file": [all, []] }],
  [".T f", ({ at }) => { rmSync(at("f")); symlinkSync("other", at("f")); }, { "the link": [all, []], "another link": [(s) => { rmSync(s.at("f")); symlinkSync("elsewhere", s.at("f")); all(s); }, ["f"]] }],
  [".M f", ({ at, put }) => { put("f", "edited\n"); chmodSync(at("f"), 0o755); }, { "the text and the mode": [all, []], "the text alone": [(s) => { chmodSync(s.at("f"), 0o644); all(s); }, ["f"]], "the mode alone": [(s) => { s.put("f", BASE); all(s); }, ["f"]] }],
  // A checkout writes other ends of lines than a commit has, and a person can keep those of the commit. Git finds the rule by the name.
  ["?? über,A. .gitattributes", ({ put, run }) => { put(".gitattributes", "über text eol=crlf\n"); run("add", ".gitattributes"); put("über", "text\r\n"); }, { "the file": [({ run, save }) => { run("add", "."); save(); }, []] }],
  ["M. f", (s) => { s.put(".gitattributes", "f text eol=crlf\n"); s.run("add", "."); s.save(); s.put("f", "edited\n"); s.run("add", "f"); }, { "the same ends of lines": [({ save }) => save(), []] }],
  // Nothing shows what else is new in a submodule than its commit.
  [".M part", (s) => {
    s.run("-c", "protocol.file.allow=always", "submodule", "add", "-q", part, "part"); all(s);
    git(s.at("part"), "commit", "-q", "--allow-empty", "-m", "feat: more");
  }, { "its commit": [all, []] }],
  // Whoever settles a conflict writes a text of their own.
  ["UU f", (s) => {
    s.run("switch", "-qc", "side"); s.put("f", "theirs\n"); all(s); s.run("switch", "-q", "main"); s.put("f", "ours\n"); all(s);
    assert.throws(() => s.run("merge", "-q", "side"));
  }, { "another text": [(s) => { s.put("f", "settled\n"); all(s); }, []] }],
]) for (const [what, [change, gone]] of Object.entries(ends))
  test(`of a path that Git calls ${left}, ${gone.length ? "a part is gone" : "nothing is gone"} after a commit of ${what}`, async () => {
    const s = await scene(leave);
    assert.equal(Buffer.from(s.left, "latin1").toString(), left);
    assert.deepEqual(await s.goneBy(change), gone);
  });
