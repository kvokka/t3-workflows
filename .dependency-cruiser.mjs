// Which module may use which. A folder uses only the folders named for it and itself; the entries assemble them all.
const LAYERS = {
  engine: [],
  git: ["engine"],
  settings: ["engine"],
  project: ["engine", "git"],
  github: ["engine", "git", "settings", "project"],
  runs: ["engine", "git", "settings", "project"],
  sessions: ["engine", "git", "settings", "project", "github", "runs"],
  evidence: ["engine", "git", "project", "runs"],
  ci: ["engine", "git", "project", "runs"],
  hints: ["engine", "git", "project", "ci"],
  planning: ["engine", "git", "project", "runs", "sessions"],
  loop: ["engine", "git", "settings", "project", "runs", "sessions", "evidence", "ci"],
  epic: ["engine", "git", "settings", "project", "github", "runs", "sessions", "evidence", "ci", "hints", "planning", "loop"],
  program: ["engine", "git", "settings", "project", "github", "runs", "sessions", "evidence", "ci", "hints", "planning", "loop", "epic"],
  commands: ["engine", "git", "project", "github", "runs", "loop", "epic", "program"],
};
// What T3 loads and what that starts. The rest of the repository serves its development.
const src = "^src/", installed = "^(?:[^/.][^/]*\\.mjs$|src/|bin/)";
const layer = ([name, uses]) => ({
  name: `${name}-uses`,
  comment: `src/${name} may use ${uses.join(", ") || "no other folder"}.`,
  severity: "error",
  from: { path: `${src}${name}/` },
  to: { path: src, pathNot: `${src}(?:${[name, ...uses].join("|")})/` },
});

export default {
  forbidden: [
    ...Object.entries(LAYERS).map(layer),
    { name: "known-folders", comment: "A new folder of src/ needs its line in LAYERS.", severity: "error",
      from: { path: src, pathNot: `${src}(?:${Object.keys(LAYERS).join("|")})/` }, to: {} },
    { name: "no-entry-from-src", comment: "Modules do not reach back into the workflows and tools that assemble them.", severity: "error",
      from: { path: src }, to: { path: "^(?:[^/.][^/]*\\.mjs$|bin/)" } },
    { name: "tools-without-engine-globals", comment: "A tool of bin/ runs without T3's globals.", severity: "error",
      from: { path: "^bin/" }, to: { path: `${src}(?!git/(?:holders|read|registry)|project/|settings/(?:file|instances|roles|trusted-users)|engine/(?:exec|files|keys|network|secrets|step|text|toml)|sessions/reading-rules|program/preflight)` } },
    { name: "no-tests-from-workflows", comment: "What T3 loads knows no tests.", severity: "error",
      from: { path: installed }, to: { path: "^tests/" } },
    { name: "no-bun-in-workflows", comment: "T3 loads the workflows in its own Node, which has no modules of Bun.", severity: "error",
      from: { path: installed }, to: { path: "^bun(?::|$)" } },
    { name: "no-circular", severity: "error", from: {}, to: { circular: true } },
    { name: "not-to-unresolvable", severity: "error", from: {}, to: { couldNotResolve: true } },
    { name: "production-packages", comment: "An installation leaves the packages for development out.", severity: "error",
      from: { path: installed }, to: { path: "node_modules/", dependencyTypesNot: ["npm"] } },
  ],
  options: {
    doNotFollow: { path: "node_modules" },
    enhancedResolveOptions: { exportsFields: ["exports"], conditionNames: ["import", "node", "default"] },
  },
};
