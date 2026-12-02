/**
 * The browser files the relay serves beside its endpoint: `script.js`, the script tag
 * file (`dist/lurk.js`), and `auto.js`, the automatic events, which the script tag file adds next to itself only when they are asked
 * for (`dist/auto.js`). The package build (`tsdown.relay.config.ts`) replaces `__LURK_FILES__` with a map of served name to the text
 * of the file it built just before, so the relay always serves the script of its own version. Run from source (the workspace, the
 * tests) nothing is built and the map is empty: the relay then answers 404 for both names, and the site copies `dist/lurk.js` and
 * `dist/auto.js` into its own static files, the documented fallback.
 */
declare const __LURK_FILES__: Readonly<Record<string, string>> | undefined;

/** The names the relay serves, each the last path segment under the endpoint. */
export const SERVED_FILES = ["script.js", "auto.js"] as const;

export type ServedFile = (typeof SERVED_FILES)[number];

export function builtFiles(): Readonly<Partial<Record<ServedFile, string>>> {
  return typeof __LURK_FILES__ === "object" && __LURK_FILES__ !== null ? __LURK_FILES__ : {};
}
