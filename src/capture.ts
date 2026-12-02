import * as LIMITS from "./limits.ts";
import type { WireHit, WirePropertyValue } from "./wire.ts";

/**
 * Builds one hit, as strict as Lurk where the page can know: Lurk refuses a whole
 * hit for one bad field, so a hit Lurk would refuse is not sent. Answers the hit, or a sentence saying why it was dropped.
 */

const NAME = /^[a-z][a-z0-9_]*$/;
/** What Lurk takes as a path: `/` then no second `/`, and no query, fragment, whitespace or backslash anywhere. */
const PATH = /^\/($|[^/?#\s\\][^?#\s\\]*)$/;
/** What Lurk refuses in any text: a control character, or half of a surrogate pair (text that is not well formed). */
export const REFUSED = /[\p{Cc}\p{Cs}]/u;

const isName = (value: unknown): value is string =>
  typeof value === "string" && value.length <= LIMITS.nameLength && NAME.test(value);

/** The first `max` characters, without a lone half of a surrogate pair at the cut (Lurk refuses text that is not well formed). */
export function cut(text: string, max: number): string {
  const out = text.slice(0, max);
  return /[\uD800-\uDBFF]$/.test(out) ? out.slice(0, -1) : out;
}

/**
 * The properties Lurk takes. A string value Lurk would refuse (a control character, a lone half of a surrogate pair) is left out
 * with its property, so the rest of the hit is kept; `say` tells why.
 */
function cleanProperties(
  input: unknown,
  valueLength: number,
  say: (message: string) => void,
): Record<string, WirePropertyValue> | string {
  if (typeof input !== "object" || input === null) return "bad properties";
  const out: Record<string, WirePropertyValue> = {};
  const keys = Object.keys(input);
  if (keys.length > LIMITS.properties) return "too many properties";
  for (const key of keys) {
    const value = (input as Record<string, unknown>)[key];
    if (!isName(key)) return `bad key ${key}`;
    if (typeof value === "string") {
      if (REFUSED.test(value)) say(`left out ${key}: bad text`);
      else out[key] = cut(value, valueLength);
    } else if (typeof value === "boolean" || (typeof value === "number" && Number.isFinite(value)))
      out[key] = value;
    else return `bad value ${key}`;
  }
  return out;
}

/**
 * A UUID for the hit, version 4, from `crypto.getRandomValues`, which every page has. `crypto.randomUUID` is left unused: it exists
 * only in secure contexts, and the script's size budget cannot carry both ways.
 */
const uuid = (): string =>
  "10000000-1000-4000-8000-100000000000".replace(/[018]/g, (c) =>
    // Each 0 and 1 is a random hex digit, each 8 one of 8 to b (the variant); the 4 stays.
    (+c ^ ((crypto.getRandomValues(new Uint8Array(1))[0] as number) & (15 >> (+c / 4)))).toString(
      16,
    ),
  );

export function makeHit(
  name: unknown,
  rawPath: string,
  properties: unknown,
  valueLength: number,
  say: (message: string) => void = () => {},
): WireHit | string {
  if (!isName(name)) return `bad name ${String(name)}`;
  // The path as Lurk stores it: the part before `?` or `#`, cut at the longest path. The query and fragment never reach Lurk, nor
  // the console.
  const bare = rawPath.split(/[?#]/)[0] as string;
  const path = cut(bare, LIMITS.pathLength);
  if (!PATH.test(path) || REFUSED.test(path)) return `bad path ${bare}`;
  const hit: WireHit = { id: uuid(), occurred_at: new Date().toISOString(), name, path };
  if (properties !== undefined) {
    const clean = cleanProperties(properties, valueLength, say);
    if (typeof clean === "string") return clean;
    if (Object.keys(clean).length > 0) hit.properties = clean;
  }
  return hit;
}
