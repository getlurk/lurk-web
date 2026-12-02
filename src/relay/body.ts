import { batchSizeMax, relayBodyBytes } from "../limits.ts";
import type { WireBody, WireHit } from "../wire.ts";

/**
 * The body the script posts (`src/wire.ts`), read and checked by the relay. Strict: a field the script does not send, a wrong type or
 * `null` refuses the whole body. Value bounds (a hit name's length, a path's form) stay Lurk's to check; the relay only makes sure
 * nothing but the script's shape is forwarded.
 */

/** `too_large` (413): over `relayBodyBytes` by `Content-Length` or while reading. `unreadable` (400): the stream failed. */
export type ReadResult = { bytes: Uint8Array } | "too_large" | "unreadable";

export async function readBody(request: Request): Promise<ReadResult> {
  const max = relayBodyBytes;
  const declared = request.headers.get("content-length");
  if (declared !== null && /^\d+$/.test(declared.trim()) && Number(declared) > max)
    return "too_large";
  if (!request.body) return { bytes: new Uint8Array() };
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      // The declared length may lie: the bytes actually read decide.
      if (total > max) {
        await reader.cancel().catch(() => undefined);
        return "too_large";
      }
      chunks.push(value);
    }
  } catch {
    return "unreadable";
  }
  const bytes = new Uint8Array(total);
  let at = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, at);
    at += chunk.byteLength;
  }
  return { bytes };
}

type Json = unknown;

const isObject = (value: Json): value is Record<string, Json> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const only = (value: Record<string, Json>, keys: readonly string[]) =>
  Object.keys(value).every((key) => keys.includes(key));
const optionalString = (value: Json) => value === undefined || typeof value === "string";

const HIT_KEYS = [
  "id",
  "occurred_at",
  "name",
  "path",
  "referrer",
  "utm_source",
  "utm_medium",
  "utm_campaign",
  "click_ids",
  "properties",
  "starts_new_context",
] as const;

function isHit(value: Json): value is WireHit {
  if (!isObject(value) || !only(value, HIT_KEYS)) return false;
  const { id, occurred_at, name, path, click_ids, properties, starts_new_context } = value;
  if (![id, occurred_at, name, path].every((field) => typeof field === "string")) return false;
  if (
    !["referrer", "utm_source", "utm_medium", "utm_campaign"].every((k) => optionalString(value[k]))
  )
    return false;
  if (starts_new_context !== undefined && typeof starts_new_context !== "boolean") return false;
  if (
    click_ids !== undefined &&
    !(
      Array.isArray(click_ids) &&
      click_ids.every(
        (click) =>
          isObject(click) &&
          only(click, ["kind", "value"]) &&
          typeof click.kind === "string" &&
          typeof click.value === "string",
      )
    )
  )
    return false;
  return (
    properties === undefined ||
    (isObject(properties) &&
      Object.values(properties).every((v) => ["string", "number", "boolean"].includes(typeof v)))
  );
}

/** The script's body, or `null` when the bytes are not exactly that shape. */
export function parseWireBody(bytes: Uint8Array): WireBody | null {
  let value: Json;
  try {
    value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    return null;
  }
  if (!isObject(value) || !only(value, ["site_id", "ref_hit_id", "visitor", "hits", "consent"]))
    return null;
  const { site_id, ref_hit_id, visitor, hits, consent } = value;
  if (typeof site_id !== "string" || !optionalString(ref_hit_id)) return null;
  // The script sends `true` or nothing; `false`, `null` and any other type are not its shape.
  if (consent !== undefined && consent !== true) return null;
  if (
    !isObject(visitor) ||
    !only(visitor, ["webdriver", "headless"]) ||
    typeof visitor.webdriver !== "boolean" ||
    typeof visitor.headless !== "boolean"
  )
    return null;
  if (!Array.isArray(hits) || hits.length === 0 || hits.length > batchSizeMax) return null;
  if (!hits.every(isHit)) return null;
  return value as unknown as WireBody;
}

/** Only the origin of a referrer is forwarded, whatever the script sent; a value that is not an http(s) URL is left out. */
export function referrerOrigin(value: string): string | undefined {
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:" ? url.origin : undefined;
  } catch {
    return undefined;
  }
}
