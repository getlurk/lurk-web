import { createRelay, type RelayConfig } from "./index.ts";

export type { RelayConfig, RelayError, RelayHandler, RelayMode } from "./index.ts";

/** What the middleware reads of Node's `IncomingMessage` (Express's `req`). No dependency on Express or its types. */
export interface NodeRequestLike extends AsyncIterable<Uint8Array | string> {
  method?: string | undefined;
  url?: string | undefined;
  /** Express's full path, the mount path included. */
  originalUrl?: string | undefined;
  headers: Record<string, string | string[] | undefined>;
  /** True when something (a body parser) already read the body. */
  readableEnded?: boolean | undefined;
}

/** What the middleware writes of Node's `ServerResponse` (Express's `res`). */
export interface NodeResponseLike {
  statusCode: number;
  setHeader(name: string, value: string | string[]): unknown;
  /** Read for `Set-Cookie` only, so that one an earlier middleware set is kept. */
  getHeader?(name: string): number | string | string[] | undefined;
  end(chunk?: Uint8Array): unknown;
}

export type ExpressMiddleware = (
  req: NodeRequestLike,
  res: NodeResponseLike,
  next: (error?: unknown) => void,
) => Promise<void>;

/** Node's headers as a standard `Headers`. Node already joins repeated headers such as `x-forwarded-for` with ", ". */
function headersOf(req: NodeRequestLike): Headers {
  const headers = new Headers();
  for (const [name, value] of Object.entries(req.headers)) {
    if (value === undefined) continue;
    for (const one of Array.isArray(value) ? value : [value]) headers.append(name, one);
  }
  return headers;
}

function streamOf(req: NodeRequestLike): ReadableStream<Uint8Array> {
  const iterator = req[Symbol.asyncIterator]();
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      const { done, value } = await iterator.next();
      if (done) controller.close();
      else controller.enqueue(typeof value === "string" ? encoder.encode(value) : value);
    },
    async cancel() {
      await iterator.return?.();
    },
  });
}

/**
 * `@getlurk/web/express`: the relay as Express (or plain Node `http`) middleware:
 * `app.use("/api/lurk", lurkMiddleware(config))`. Mount it **before** any body parser (`express.json()`): the relay reads the raw
 * body itself to hold it to the size limit. A body something else already read is answered 502 and reported as `body_consumed`.
 * The URL's host is never read: the core reads `Origin`, `Host` and the configured headers, and the path's last segment.
 */
export function lurkMiddleware(config: RelayConfig): ExpressMiddleware {
  const relay = createRelay(config);
  return async (req, res) => {
    let response: Response;
    const method = (req.method ?? "GET").toUpperCase();
    try {
      if (method === "POST" && req.readableEnded === true) {
        try {
          config.onError?.({ code: "body_consumed" });
        } catch {}
        response = new Response(null, { status: 502, headers: { "cache-control": "no-store" } });
      } else {
        const init: RequestInit & { duplex?: "half" } = { method, headers: headersOf(req) };
        if (method !== "GET" && method !== "HEAD") {
          init.body = streamOf(req);
          init.duplex = "half";
        }
        response = await relay(
          new Request(`http://relay.invalid${req.originalUrl ?? req.url ?? "/"}`, init),
        );
      }
    } catch {
      response = new Response(null, { status: 400, headers: { "cache-control": "no-store" } });
    }
    res.statusCode = response.status;
    response.headers.forEach((value, name) => {
      if (name !== "set-cookie") res.setHeader(name, value);
    });
    // The relay's one `Set-Cookie` (`lurk_vid`) is added to any an earlier middleware already put on `res`, never in its place.
    const cookies = response.headers.getSetCookie();
    if (cookies.length > 0) {
      const before = res.getHeader?.("set-cookie");
      const kept = before === undefined ? [] : Array.isArray(before) ? before : [String(before)];
      res.setHeader("set-cookie", [...kept, ...cookies]);
    }
    const bytes = response.body ? new Uint8Array(await response.arrayBuffer()) : undefined;
    res.end(bytes);
  };
}
