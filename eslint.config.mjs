import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    // Exclude obsolete archives, local caches, temporary Codex attachments and generated artifacts
    "_archive/**",
    "**/_archive/**",
    ".codex-attachments/**",
    "**/.codex-attachments/**",
    "**/.cache",
    "**/.cache/**",
    ".turbo/**",
    "**/.turbo/**",
    "dist/**",
    "**/dist/**",
    "*.parcel-cache",
    "*.tmp",
    "*.temp",
    "*.zip",
    "*.tgz",
    "*.tar.gz",
  ]),
]);

export default eslintConfig;
