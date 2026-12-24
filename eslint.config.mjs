import js from "@eslint/js";
import globals from "globals";

export default [
  js.configs.recommended,
  {
    // T3 gives a workflow file these names without an import.
    languageOptions: { globals: { ...globals.node, T3: "readonly", Effect: "readonly", Schema: "readonly", Option: "readonly" } },
    linterOptions: { reportUnusedDisableDirectives: "error", noInlineConfig: true },
    rules: {
      "max-lines": ["error", 500],
      "no-unused-vars": ["error", { argsIgnorePattern: "^_", destructuredArrayIgnorePattern: "^_", ignoreRestSiblings: true }],
    },
  },
];
