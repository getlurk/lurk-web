import { readFileSync } from "node:fs";
import { defineConfig } from "tsdown";

/**
 * The relay helpers' build, run by `pnpm build` after `tsdown.config.ts`:
 * the relay serves the browser files of its own version, so it needs them built first, and tsdown builds the entries of
 * one config in parallel. `__LURK_FILES__` (`src/relay/script.ts`) becomes a map of served name to that file's text: `script.js` is
 * `dist/lurk.js`, `auto.js` is `dist/auto.js` (the name the script tag file loads it by). The browser files never import these
 * entries, so the script's size budget does not see them.
 */
const built = (file: string) => readFileSync(new URL(`dist/${file}`, import.meta.url), "utf8");
const files = { "script.js": built("lurk.js"), "auto.js": built("auto.js") };

export default defineConfig({
  entry: {
    relay: "src/relay/index.ts",
    next: "src/relay/next.ts",
    express: "src/relay/express.ts",
    workers: "src/relay/workers.ts",
  },
  format: "esm",
  platform: "neutral",
  target: "es2022",
  dts: true,
  clean: false,
  define: { __LURK_FILES__: JSON.stringify(files) },
});
