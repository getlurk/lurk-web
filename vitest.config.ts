import { defineConfig } from "vitest/config";
import { AUTO_INTEGRITY } from "./src/test-support/auto-integrity.ts";

export default defineConfig({
  // The build puts the real hash of `dist/auto.js` here (`tsdown.config.ts`); the source under test has none.
  define: { __LURK_AUTO_INTEGRITY__: JSON.stringify(AUTO_INTEGRITY) },
  test: {
    environment: "happy-dom",
    environmentOptions: { happyDOM: { url: "https://shop.example/pricing" } },
    include: ["src/**/*.test.ts"],
    restoreMocks: true,
    unstubGlobals: true,
  },
});
