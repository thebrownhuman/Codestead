import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

export default defineConfig([
  ...nextVitals,
  ...nextTs,
  globalIgnores([
    ".superpowers/**",
    ".local-dev/**",
    "graphify-out/**",
    ".next/**",
    ".next-e2e-*/**",
    "coverage/**",
    // Deterministic esbuild output is byte-compared to its linted TypeScript graph.
    // Keep this exact artifact excluded; sibling runtime files remain linted.
    "infra/runtime/production-load-test-control-service.mjs",
    "infra/runtime/production-load-fixture-runtime.mjs",
    "playwright-report/**",
    "public/monaco/**",
    "services/runner/dist/**",
    "test-artifacts/**",
    "test-results/**",
  ]),
  {
    // Everything a component imports from a route ends up in the browser bundle.
    files: ["src/components/**/*.{ts,tsx}"],
    ignores: ["**/__tests__/**"],
    rules: {
      "@typescript-eslint/no-restricted-imports": ["error", {
        patterns: [{
          group: ["@/app/api/**", "**/app/api/**"],
          message: "Server route code must not reach the browser; move the shared part to src/lib.",
          allowTypeImports: true,
        }],
      }],
      // The browser's "Failed to fetch" and codes like NOT_FOUND say nothing to a person.
      "no-restricted-syntax": ["error", {
        selector: "ConditionalExpression[test.operator='instanceof'][test.right.name='Error'][consequent.property.name='message']",
        message: "Use errorText(cause, fallback) from @/lib/http/error-text, so people never read a raw error.",
      }],
    },
  },
]);
