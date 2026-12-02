import { COLLECT_PATH, type WireAnswer, type WireBody, type WireHit } from "../wire.ts";
import { parseWireBody, readBody, referrerOrigin } from "./body.ts";
import { connectionSettings } from "./connection.ts";
import { cookieDomainOf, visitorFor } from "./cookie.ts";
import { type IpSource, visitorIp } from "./ip.ts";
import { builtFiles, SERVED_FILES, type ServedFile } from "./script.ts";

/**
 * `@getlurk/web/relay`: the relay core. It runs on the brand's own domain, takes the
 * script's body (`src/wire.ts`), adds what only a server knows (the visitor's IP address, user agent and country, the origin, the mode,
 * the project key) and calls Lurk's `web.collect`. Standard `Request`, `Response` and `fetch` only, so it runs in Node, Next.js and
 * Workers alike; the framework adapters (`next.ts`, `express.ts`, `workers.ts`) only translate to and from it.
 *
 * What it never does: put the project key in a response, a log line or `onError`; pass Lurk's error text on; read a forwarding header
 * other than the one it was given; send CORS headers; log anything; forward a cookie. Of the `Cookie` header it reads only its own
 * `lurk_vid`, and only in mode `full` for a page that consented (`cookie.ts`); its value goes to Lurk as `visitor_id`, never in a
 * response or `onError`.
 */

export {
  type IdentifyConfig,
  type IdentifyInput,
  type IdentifyResult,
  identify,
} from "./identify.ts";

export type RelayMode = "count" | "full";

export interface RelayConfig {
  /** Required. From the server's environment, never from a request. */
  projectKey: string;
  /** Required. The header your edge sets to the visitor's address, for example `cf-connecting-ip`. No default. */
  ipHeader: string;
  /** Required only when `ipHeader` is `x-forwarded-for`: how many proxies you run. The address is counted from the right. */
  forwardedHops?: number;
  /** For example `cf-ipcountry`. Without it the country is unknown. */
  countryHeader?: string;
  /**
   * Default `count`. A function decides per visitor; `off` sends nothing. Only in `full`, and only for a page that called
   * `lurk.consent(true)`, does the relay keep a visitor id in the cookie `lurk_vid` and send it to Lurk.
   */
  mode?: RelayMode | ((country: string | null) => RelayMode | "off");
  /**
   * Mode `full` only: a parent domain for the cookie `lurk_vid`, such as `shop.example` so that `www.shop.example` and
   * `app.shop.example` share it (your sign-in may run on another subdomain). Default: the exact host the relay answers on.
   */
  cookieDomain?: string;
  /** If set, only these site ids are forwarded. */
  sites?: string[];
  /** The site's public origins. Needed when a proxy rewrites `Host`; without it the origin's host must equal `Host`. */
  allowedOrigins?: string[];
  /** Default `https://api.getlurk.com`. */
  apiUrl?: string;
  /** Default 3,000. */
  timeoutMs?: number;
  /** For your own logs. Never holds the key, a request body or Lurk's error text. */
  onError?: (error: RelayError) => void;
}

/**
 * Why the relay could not deliver a body. `ip_header`: the configured header was missing or not an address; `user_agent`: none was
 * sent; `timeout` and `network`: Lurk did not answer; `lurk_status`: Lurk answered with an error `status`; `lurk_answer`: Lurk's 200
 * was not the expected counts; `exception`: something in the relay or your `mode` function threw; `body_consumed`: something read the
 * request body before the relay (Express: mount the relay before a body parser); `cookie_domain`: the page's host is not
 * `cookieDomain` or under it, so the body was sent without a visitor id.
 */
export interface RelayError {
  code:
    | "cookie_domain"
    | "ip_header"
    | "user_agent"
    | "timeout"
    | "network"
    | "lurk_status"
    | "lurk_answer"
    | "exception"
    | "body_consumed";
  status?: number;
}

export type RelayHandler = (request: Request) => Promise<Response>;

const COLLECT = "/v1/web/collect";

function fail(message: string): never {
  throw new Error(`@getlurk/web relay: ${message}`);
}

/** An origin as `URL` writes it (`https://shop.example`), or `null` for anything that is not a bare http(s) origin. */
function canonicalOrigin(value: string): string | null {
  try {
    const url = new URL(value);
    const bare = url.pathname === "/" && !url.search && !url.hash && !url.username && !url.password;
    return bare && (url.protocol === "https:" || url.protocol === "http:") ? url.origin : null;
  } catch {
    return null;
  }
}

/** Startup checks: a missing key or address header, or a setting the relay would have to guess around, throws here, not per request. */
function settings(config: RelayConfig) {
  const connection = connectionSettings(config);
  if (typeof config.ipHeader !== "string" || config.ipHeader.trim() === "")
    fail("ipHeader is required: the header your edge sets to the visitor's address.");
  const header = config.ipHeader.trim().toLowerCase();
  const ip: IpSource = { header };
  if (header === "x-forwarded-for") {
    const hops = config.forwardedHops;
    if (typeof hops !== "number" || !Number.isInteger(hops) || hops < 1)
      fail("forwardedHops (a whole number, at least 1) is required with x-forwarded-for.");
    ip.hops = hops;
  }
  const allowed = config.allowedOrigins?.map(
    (origin) => canonicalOrigin(origin) ?? fail(`allowedOrigins holds "${origin}", not an origin.`),
  );
  let cookieDomain: string | undefined;
  if (config.cookieDomain !== undefined)
    cookieDomain =
      (typeof config.cookieDomain === "string" ? cookieDomainOf(config.cookieDomain) : null) ??
      fail("cookieDomain must be a domain of two labels or more, such as shop.example.");
  return {
    cookieDomain,
    key: connection.key,
    ip,
    country: config.countryHeader?.trim().toLowerCase(),
    mode: config.mode ?? "count",
    sites: config.sites ? new Set(config.sites) : undefined,
    allowed,
    url: `${connection.apiUrl}${COLLECT}`,
    timeout: connection.timeout,
    onError: config.onError,
  };
}

/** No body, never cached. Every answer of the relay but the script and the counts. */
const empty = (status: number, headers: Record<string, string> = {}) =>
  new Response(null, { status, headers: { "cache-control": "no-store", ...headers } });

/** The page's origin, only from the `Origin` header, and only when it is this site (step 2). `X-Forwarded-Host` is never read. */
function thisSite(request: Request, allowed: string[] | undefined): string | null {
  const header = request.headers.get("origin");
  if (header === null) return null;
  const origin = canonicalOrigin(header);
  if (origin === null) return null;
  if (allowed) return allowed.includes(origin) ? origin : null;
  const host = request.headers.get("host");
  if (host === null || host === "") return null;
  try {
    const url = new URL(origin);
    return new URL(`${url.protocol}//${host}`).host === url.host ? origin : null;
  } catch {
    return null;
  }
}

const COUNT_KEYS = ["accepted", "duplicates", "rejected", "deferred", "ignored"] as const;

/** Lurk's 200 answer cut to the counts the script reads, or `null` when it is not that shape. */
function counts(value: unknown): WireAnswer | null {
  if (typeof value !== "object" || value === null) return null;
  const record = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const key of COUNT_KEYS) {
    const n = record[key];
    if (typeof n !== "number" || !Number.isInteger(n) || n < 0) return null;
    out[key] = n;
  }
  if (record.context !== "ready" && record.context !== "deferred") return null;
  out.context = record.context;
  return out as unknown as WireAnswer;
}

/** One hit as the script's shape names it, nothing more; the referrer cut to its origin again. */
function forwardHit(hit: WireHit): WireHit {
  const out: WireHit = { id: hit.id, occurred_at: hit.occurred_at, name: hit.name, path: hit.path };
  const referrer = hit.referrer === undefined ? undefined : referrerOrigin(hit.referrer);
  if (referrer !== undefined) out.referrer = referrer;
  if (hit.utm_source !== undefined) out.utm_source = hit.utm_source;
  if (hit.utm_medium !== undefined) out.utm_medium = hit.utm_medium;
  if (hit.utm_campaign !== undefined) out.utm_campaign = hit.utm_campaign;
  if (hit.click_ids !== undefined)
    out.click_ids = hit.click_ids.map(({ kind, value }) => ({ kind, value }));
  if (hit.properties !== undefined) out.properties = { ...hit.properties };
  if (hit.starts_new_context !== undefined) out.starts_new_context = hit.starts_new_context;
  return out;
}

/** A hash of a served file's text for its `ETag`, so a browser revalidates instead of downloading it again. */
function etagOf(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193);
  return `"${(hash >>> 0).toString(16)}-${text.length.toString(16)}"`;
}

type Served = Partial<Record<ServedFile, { text: string; etag: string }>>;

/** The built files and their `ETag`s, worked out once when the relay is made. Empty when run from source. */
function servedFiles(): Served {
  const out: Served = {};
  const files = builtFiles();
  for (const name of SERVED_FILES) {
    const text = files[name];
    if (typeof text === "string") out[name] = { text, etag: etagOf(text) };
  }
  return out;
}

function serveFile(request: Request, file: Served[ServedFile]): Response {
  if (!file) return empty(404);
  const headers = {
    "content-type": "text/javascript; charset=utf-8",
    "cache-control": "no-cache",
    "x-content-type-options": "nosniff",
    etag: file.etag,
  };
  if (request.headers.get("if-none-match") === file.etag)
    return new Response(null, { status: 304, headers });
  return new Response(file.text, { status: 200, headers });
}

/**
 * The relay. Throws at startup on a missing `projectKey` or `ipHeader`, or `x-forwarded-for` without `forwardedHops`. At request time
 * it never throws: every failure is an answer with no body.
 */
export function createRelay(config: RelayConfig): RelayHandler {
  const s = settings(config);
  const served = servedFiles();
  const report = (error: RelayError) => {
    try {
      s.onError?.({ ...error });
    } catch {}
  };

  async function collect(request: Request): Promise<Response> {
    // 2. The origin, from the `Origin` header only, must be this site.
    const origin = thisSite(request, s.allowed);
    if (origin === null) return empty(403);
    // 3. Global Privacy Control or Do Not Track: nothing about this visitor reaches Lurk.
    if (
      request.headers.get("sec-gpc")?.trim() === "1" ||
      request.headers.get("dnt")?.trim() === "1"
    )
      return empty(204);
    // 4. Size, from `Content-Length` and again while reading.
    const read = await readBody(request);
    if (read === "too_large") return empty(413);
    if (read === "unreadable") return empty(400);
    // 5. Exactly the script's shape; then the site list.
    const body = parseWireBody(read.bytes);
    if (body === null) return empty(400);
    if (s.sites && !s.sites.has(body.site_id)) return empty(403);
    // 6. The mode; `off` sends nothing.
    const countryValue = s.country ? request.headers.get(s.country)?.trim() : undefined;
    const country = countryValue && /^[A-Z]{2}$/.test(countryValue) ? countryValue : null;
    const mode = typeof s.mode === "function" ? s.mode(country) : s.mode;
    if (mode === "off") return empty(204);
    if (mode !== "count" && mode !== "full") throw new Error("mode");
    // 7. The visitor's network values, from the configured headers only; then the call.
    const ip = visitorIp(request.headers, s.ip);
    if (ip === null) {
      report({ code: "ip_header" });
      return empty(400);
    }
    const userAgent = request.headers.get("user-agent");
    if (!userAgent) {
      report({ code: "user_agent" });
      return empty(400);
    }
    // 8. The visitor id: only in mode `full`, for a page that consented. Without both, no id is read, made or sent, and no cookie set.
    const visitor =
      mode === "full" && body.consent === true
        ? visitorFor(request.headers.get("cookie"), origin, s.cookieDomain)
        : null;
    if (visitor === "outside") report({ code: "cookie_domain" });
    const known = visitor === "outside" ? null : visitor;
    return send(
      buildRequest(body, origin, { ip, userAgent, country }, mode, known?.id),
      known?.cookie,
    );
  }

  function buildRequest(
    body: WireBody,
    origin: string,
    net: { ip: string; userAgent: string; country: string | null },
    mode: RelayMode,
    visitorId: string | undefined,
  ) {
    return {
      site_id: body.site_id,
      origin,
      source: "browser",
      visitor: {
        ip: net.ip,
        user_agent: net.userAgent,
        country: net.country,
        webdriver: body.visitor.webdriver,
        headless: body.visitor.headless,
      },
      context: visitorId
        ? { mode, consent: "given", visitor_id: visitorId }
        : { mode, consent: "not_given" },
      ...(body.ref_hit_id !== undefined ? { ref_hit_id: body.ref_hit_id } : {}),
      hits: body.hits.map(forwardHit),
    };
  }

  /**
   * Calls Lurk. `cookie`, a new visitor id's `Set-Cookie`, goes on the answer only when Lurk stored a hit of the body (accepted or a
   * duplicate): with the tier off or not allowed Lurk defers the whole body, and no cookie is set. It is the only `Set-Cookie` the
   * relay ever sends.
   */
  async function send(payload: object, cookie?: string): Promise<Response> {
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, s.timeout);
    try {
      let answer: Response;
      try {
        answer = await globalThis.fetch(s.url, {
          method: "POST",
          headers: {
            authorization: `Bearer ${s.key}`,
            "content-type": "application/json",
            accept: "application/json",
          },
          body: JSON.stringify(payload),
          redirect: "manual",
          signal: controller.signal,
        });
      } catch {
        report({ code: timedOut ? "timeout" : "network" });
        return empty(503);
      }
      if (answer.status === 200) {
        const value = await answer.json().catch(() => undefined);
        const result = counts(value);
        if (result) {
          const headers: Record<string, string> = { "cache-control": "no-store" };
          if (cookie && result.accepted + result.duplicates > 0) headers["set-cookie"] = cookie;
          return Response.json(result, { headers });
        }
        report({ code: timedOut ? "timeout" : "lurk_answer", status: 200 });
        return empty(timedOut ? 503 : 502);
      }
      await answer.body?.cancel().catch(() => undefined);
      report({ code: "lurk_status", status: answer.status });
      // Lurk's `validation_failed` is 422.
      if (answer.status === 422) return empty(400);
      if (answer.status === 409) return empty(409);
      if (answer.status === 429) {
        const after = answer.headers.get("retry-after")?.trim();
        return empty(429, after && /^\d{1,6}$/.test(after) ? { "retry-after": after } : {});
      }
      if (answer.status === 503) return empty(503);
      return empty(502);
    } finally {
      clearTimeout(timer);
    }
  }

  return async (request) => {
    try {
      const path = new URL(request.url).pathname;
      // 1. The script file, and the methods.
      const name = SERVED_FILES.find((file) => path.endsWith(`/${file}`));
      if (name)
        return request.method === "GET"
          ? serveFile(request, served[name])
          : empty(405, { allow: "GET" });
      if (!path.endsWith(COLLECT_PATH)) return empty(404);
      if (request.method !== "POST") return empty(405, { allow: "POST" });
      return await collect(request);
    } catch {
      report({ code: "exception" });
      return empty(502);
    }
  };
}
