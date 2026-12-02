import { relayCookieDays, relayIdentifyCookieHeaderBytes } from "../limits.ts";

/**
 * The identified tier's visitor id cookie. One cookie, `lurk_vid`, on the brand's own domain: path `/`, host-only unless the relay names a parent domain (`cookieDomain`),
 * readable by the page so the script can delete it (no `HttpOnly`), `SameSite=Lax`, `Secure` on an https page. It lasts
 * `relayCookieDays` from when the relay set it and is not renewed. The script deletes it with this name and path at every scope from
 * the page's host up (`src/privacy.ts`), so a parent `Domain` needs no request to the relay.
 */

const VISITOR_COOKIE = "lurk_vid";

/** A visitor id as Lurk takes it (`identity-codec.ts`), written the way `crypto.randomUUID` writes one: lower case. */
const VISITOR_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** A parent domain the brand may name: two labels or more, letters, digits and hyphens; a top-level domain alone is refused. */
const DOMAIN = /^(?!-)[a-z0-9-]{1,63}(?<!-)(\.(?!-)[a-z0-9-]{1,63}(?<!-))+$/;

/** `cookieDomain` as the relay uses it (lower case, no leading dot), or `null` when it is not a domain the relay can set. */
export function cookieDomainOf(value: string): string | null {
  const domain = value.trim().toLowerCase().replace(/^\./, "");
  return domain.length <= 253 && DOMAIN.test(domain) ? domain : null;
}

/** True when the page's host is the cookie's domain or under it; a browser refuses a cookie for any other domain. */
function coversHost(domain: string, host: string): boolean {
  const name = host.toLowerCase();
  return name === domain || name.endsWith(`.${domain}`);
}

/**
 * The visitor of a consenting page in mode `full`: the id in its `lurk_vid` cookie, or a new random one with the `Set-Cookie` that
 * would store it. `outside` when the page's host is not `domain` or under it: the browser would refuse that cookie, and a new id on
 * every request would count one visitor many times, so no id is sent.
 */
export function visitorFor(
  cookieHeader: string | null,
  origin: string,
  domain: string | undefined,
): { id: string; cookie?: string } | "outside" {
  if (domain && !coversHost(domain, new URL(origin).hostname)) return "outside";
  const known = visitorIdOf(cookieHeader);
  if (known) return { id: known };
  const id = globalThis.crypto.randomUUID();
  return {
    id,
    cookie: visitorCookie(id, {
      ...(domain ? { domain } : {}),
      secure: origin.startsWith("https:"),
    }),
  };
}

/**
 * Collection keeps the first valid `lurk_vid`. Identification opts into strict parsing: a bounded ASCII Cookie header,
 * exactly one occurrence, and an unpadded UUID value. Comma-joined Cookie headers are refused too (Headers can join them
 * this way); choosing between host-only and parent-domain cookies could join the wrong visitor to a person.
 */
export function visitorIdOf(header: string | null, strict = false): string | null {
  if (!header) return null;
  if (
    strict &&
    (header.length > relayIdentifyCookieHeaderBytes ||
      !/^[\x20-\x7e]*$/.test(header) ||
      header.includes(","))
  )
    return null;
  let found: string | null = null;
  for (const part of header.split(";")) {
    const at = part.indexOf("=");
    if (at === -1) {
      if (strict && part.trim() === VISITOR_COOKIE) return null;
      continue;
    }
    if (part.slice(0, at).trim() !== VISITOR_COOKIE) continue;
    if (strict && part.slice(0, at).trimStart() !== VISITOR_COOKIE) return null;
    const value = strict ? part.slice(at + 1) : part.slice(at + 1).trim();
    if (strict) {
      if (found || !VISITOR_ID.test(value)) return null;
      found = value;
    } else if (VISITOR_ID.test(value)) return value;
  }
  return found;
}

/** The one `Set-Cookie` value that stores a new visitor id. */
function visitorCookie(id: string, options: { domain?: string; secure: boolean }): string {
  return [
    `${VISITOR_COOKIE}=${id}`,
    `Max-Age=${relayCookieDays * 86_400}`,
    "Path=/",
    ...(options.domain ? [`Domain=${options.domain}`] : []),
    "SameSite=Lax",
    ...(options.secure ? ["Secure"] : []),
  ].join("; ");
}
