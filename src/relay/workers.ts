import { createRelay, type RelayConfig, type RelayHandler } from "./index.ts";

export type { RelayConfig, RelayError, RelayHandler, RelayMode } from "./index.ts";

/**
 * `@getlurk/web/workers`: the relay for Cloudflare Workers. A Worker's request is a
 * standard `Request`, so this is the core as it is:
 * `const relay = lurkHandler({ projectKey: env.LURK_KEY, ipHeader: "cf-connecting-ip", countryHeader: "cf-ipcountry" })`, then
 * `return relay(request)` for the paths under your endpoint.
 */
export function lurkHandler(config: RelayConfig): RelayHandler {
  return createRelay(config);
}
