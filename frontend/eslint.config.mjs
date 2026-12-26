import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";
import meperpos from "./eslint-plugin-meperpos/index.mjs";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Local rules that encode bugs this repo already paid for. Always errors:
  // they are never baselined (see docs/bug-rule-log.md).
  {
    plugins: { meperpos },
    rules: {
      "meperpos/no-raw-api-error-message": "error",
    },
  },
  // Lint baseline (trust stack Phase 1, see docs/bug-rule-log.md). When
  // `npm run lint:ci` became a blocking CI step, three files already failed the
  // React Compiler rules (5 errors on master ca23465). Fixing them changes
  // render behavior, so here only the one left reports as a warning; every
  // other file keeps it as an error. This block may only shrink: fix a file,
  // delete its line, run `npm run lint:ci`. Never add a file to it.
  {
    files: ["src/components/ui/ImageUpload.tsx"],
    rules: { "react-hooks/set-state-in-effect": "warn" },
  },
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
  ]),
]);

export default eslintConfig;
