import { createRelay, type RelayConfig } from "./index.ts";

export type { RelayConfig, RelayError, RelayHandler, RelayMode } from "./index.ts";

/** A Next.js App Router route handler. Next passes a second argument (the route's params), which the relay does not read. */
export type NextRouteHandler = (request: Request) => Promise<Response>;

/**
 * `@getlurk/web/next`: the relay as a Next.js App Router route. In
 * `app/api/lurk/[...lurk]/route.ts`: `export const { GET, POST } = lurkRoute(config)`. `GET` serves `script.js`, `POST` takes
 * `collect`; both are the same core, which reads the path's last segment.
 */
export function lurkRoute(config: RelayConfig): { GET: NextRouteHandler; POST: NextRouteHandler } {
  const relay = createRelay(config);
  const handler: NextRouteHandler = (request) => relay(request);
  return { GET: handler, POST: handler };
}
