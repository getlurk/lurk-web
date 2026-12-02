import { createHash } from "node:crypto";
import { defineConfig, type UserConfig } from "tsdown";

/**
 * Three builds: the ESM entry for bundlers, with types, and two minified IIFE files, one
 * each because an IIFE cannot be split: the script tag file `dist/lurk.js`, which sets `window.lurk`, and `dist/auto.js`, the
 * automatic events, which the first adds to the page only when they are asked for. `scripts/size.ts` holds `lurk.js` to its gzip budget.
 *
 * `lurk.js` carries the integrity hash of the `auto.js` built beside it (`__LURK_AUTO_INTEGRITY__`, `src/tag.ts`). tsdown builds the
 * three at once, so the `auto.js` build hands its final bytes over (`generateBundle`, after minifying) and the `lurk.js` build waits
 * for them before it writes the hash in place of a stand-in. `scripts/size.ts` checks the hash in `dist/lurk.js` against `dist/auto.js`.
 * When the `auto.js` build fails, the `lurk.js` build fails too, with a message, instead of waiting for bytes that never come.
 *
 * Watch mode: the hand-over happens once, so a rebuild of `lurk.js` after a change under `src/auto*.ts` carries the first `auto.js`'s
 * hash. A watch build is for looking at the page, not for shipping; the release build, the pin check and `scripts/size.ts` all
 * build afresh and fail on a stale hash.
 */
const STAND_IN = `sha384-${"0".repeat(64)}`;

let handOver: (code: string) => void = () => {};
let giveUp: (error: Error) => void = () => {};
const autoCode = new Promise<string>((resolve, reject) => {
  handOver = resolve;
  giveUp = reject;
});
// Read only by the `lurk.js` build; when that one has failed first, nobody reads a rejection and it must not end the process.
autoCode.catch(() => undefined);

const iife = (name: string, entry: string, extra: Partial<UserConfig> = {}): UserConfig => ({
  entry: { [name]: entry },
  format: "iife",
  platform: "browser",
  target: "es2020",
  minify: true,
  dts: false,
  clean: false,
  // No comments in the browser files: the `@__PURE__` marks the bundler leaves before `new` are of no use to a page (about 20 bytes
  // gzipped of the budget).
  outputOptions: { entryFileNames: "[name].js", comments: false },
  ...extra,
});

export default defineConfig([
  {
    entry: { index: "src/index.ts" },
    format: "esm",
    platform: "browser",
    target: "es2020",
    dts: true,
  },
  iife("lurk", "src/tag.ts", {
    define: { __LURK_AUTO_INTEGRITY__: JSON.stringify(STAND_IN) },
    plugins: [
      {
        name: "lurk-auto-integrity",
        async generateBundle(_options, bundle) {
          const chunk = bundle["lurk.js"];
          if (chunk?.type !== "chunk" || !chunk.code.includes(STAND_IN))
            throw new Error("lurk.js has no stand-in for the integrity hash of auto.js");
          const hash = createHash("sha384")
            .update(await autoCode, "utf8")
            .digest("base64");
          chunk.code = chunk.code.replace(STAND_IN, `sha384-${hash}`);
        },
      },
    ],
  }),
  iife("auto", "src/auto-tag.ts", {
    plugins: [
      {
        name: "lurk-auto-hand-over",
        generateBundle(_options, bundle) {
          const chunk = bundle["auto.js"];
          if (chunk?.type === "chunk") handOver(chunk.code);
        },
        buildEnd(error) {
          if (error)
            giveUp(
              new Error("the auto.js build failed, so lurk.js has no hash to carry", {
                cause: error,
              }),
            );
        },
        closeBundle() {
          // A no-op after a hand-over; otherwise this build ended without producing auto.js.
          giveUp(
            new Error("the auto.js build produced no auto.js, so lurk.js has no hash to carry"),
          );
        },
      },
    ],
  }),
]);
