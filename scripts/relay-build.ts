/**
 * The relay build check: builds the package, then asks the built Workers entry for
 * each file the relay serves and fails unless it answers the built file byte for byte (`script.js` is `dist/lurk.js`, `auto.js` is
 * `dist/auto.js`). It runs at the end of the package's `test` script. Failure mode: the relay build does not embed a file (the define
 * is lost, the build order changes) and every script-tag site gets 404, or an older file than the relay's own.
 *
 * Usage: node scripts/relay-build.ts
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = new URL("../", import.meta.url);
// What the package's `build` script runs, with the package's own tsdown and not `pnpm run`: the public mirror is installed with npm.
const tsdown = fileURLToPath(new URL("node_modules/.bin/tsdown", root));
for (const args of [[], ["-c", "tsdown.relay.config.ts"]])
  execFileSync(tsdown, args, { cwd: root, stdio: ["ignore", "ignore", "inherit"] });

const { lurkHandler } = (await import(new URL("dist/workers.js", root).href)) as {
  lurkHandler: (config: object) => (request: Request) => Promise<Response>;
};
const relay = lurkHandler({ projectKey: "build-check", ipHeader: "cf-connecting-ip" });
let failed = false;
for (const [served, file] of [
  ["script.js", "lurk.js"],
  ["auto.js", "auto.js"],
] as const) {
  const text = readFileSync(new URL(`dist/${file}`, root), "utf8");
  const response = await relay(new Request(`https://shop.example/api/lurk/${served}`));
  if (response.status !== 200 || (await response.text()) !== text) {
    console.error(`dist/workers.js: ${served} answered ${response.status}, not dist/${file}`);
    failed = true;
  } else console.info(`dist/workers.js: serves dist/${file} as ${served} (${text.length} bytes)`);
}
if (failed) process.exit(1);
