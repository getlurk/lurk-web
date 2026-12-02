/**
 * What `__LURK_AUTO_INTEGRITY__` is in the unit tests (`vitest.config.ts`): the tests run the source, which no build has given the real
 * hash of `dist/auto.js`. The build's own value is checked against the built file by `scripts/size.ts` and the browser specs.
 */
export const AUTO_INTEGRITY = "sha384-unit-tests-are-not-built";
