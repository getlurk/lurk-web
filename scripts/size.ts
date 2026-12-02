/**
 * The size check: builds the package, gzips the script tag file `dist/lurk.js` (and reports `dist/auto.js`) and
 * fails when it is over the budget (`LIMITS.gzipBytes`, registered as `WEB_SCRIPT_LIMITS.scriptGzipBytesMax`). It runs at the end
 * of the package's `test` script, so a pull request that grows the script past the budget fails its tests. It also fails when
 * `dist/lurk.js` does not carry the integrity hash of the `dist/auto.js` built with it (`tsdown.config.ts`).
 *
 * Usage: node scripts/size.ts [--no-build]
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import * as LIMITS from "../src/limits.ts";

const root = new URL("../", import.meta.url);
if (!process.argv.includes("--no-build"))
  // The package's own tsdown, not `pnpm exec`: the public mirror is installed with npm.
  execFileSync(fileURLToPath(new URL("node_modules/.bin/tsdown", root)), {
    cwd: root,
    stdio: ["ignore", "ignore", "inherit"],
  });

const file = readFileSync(new URL("dist/lurk.js", root));
const gzipped = gzipSync(file, { level: 9 }).length;
const auto = readFileSync(new URL("dist/auto.js", root));
// The tag file adds `auto.js` with this hash in hosted collection: any other bytes and the browser refuses the automatic events.
const autoIntegrity = `sha384-${createHash("sha384").update(auto).digest("base64")}`;
if (!file.toString("utf8").includes(autoIntegrity)) {
  console.error(
    `dist/lurk.js does not carry the integrity hash of dist/auto.js (${autoIntegrity})`,
  );
  process.exit(1);
}
console.info(`dist/lurk.js carries the integrity hash of dist/auto.js (${autoIntegrity})`);
console.info(
  `dist/auto.js: ${auto.length} bytes, ${gzipSync(auto, { level: 9 }).length} bytes gzipped (no budget of its own)`,
);
const line = `dist/lurk.js: ${file.length} bytes, ${gzipped} bytes gzipped, budget ${LIMITS.gzipBytes} bytes gzipped`;
if (gzipped > LIMITS.gzipBytes) {
  console.error(`${line}: over the budget`);
  process.exit(1);
}
console.info(line);
