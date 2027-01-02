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
