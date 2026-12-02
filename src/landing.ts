import { REFUSED } from "./capture.ts";
import * as LIMITS from "./limits.ts";
import type { WireHit } from "./wire.ts";

/**
 * What the landing URL and the referrer add to the first page view of a page load:
 * the three `utm_*` values, the click ids of the nine kinds Lurk knows, and the referrer's origin when it is another origin. Nothing
 * else of the URL is read. A value Lurk would refuse (it refuses the whole hit) is left out, never cut: a cut tag is another tag.
 */
const KEYS = [
  "utm_source",
  "utm_medium",
  "utm_campaign",
  "gclid",
  "dclid",
  "gbraid",
  "wbraid",
  "msclkid",
  "fbclid",
  "ttclid",
  "li_fat_id",
  "twclid",
];

export function landing(captureReferrer: boolean): Partial<WireHit> {
  const query = new URLSearchParams(location.search);
  const out: Record<string, unknown> = {};
  const ids: { kind: string; value: string }[] = [];
  for (const key of KEYS) {
    const value = query.get(key);
    const utm = key.startsWith("utm");
    // Lurk takes a click id value up to 1,024 characters, the same number as the longest property value.
    if (
      value &&
      value.length <= (utm ? LIMITS.utmLength : LIMITS.valueLengthMax) &&
      !REFUSED.test(value)
    )
      if (utm) out[key] = value;
      else ids.push({ kind: key, value });
  }
  if (ids.length > 0) out.click_ids = ids;
  // The origin, as the browser writes it, when it is another one. `document.referrer` has no credentials, space or backslash.
  if (captureReferrer) {
    const from = /^https?:\/\/[^/?#]+/.exec(document.referrer)?.[0];
    if (from && from !== location.origin && from.length <= LIMITS.referrerLength)
      out.referrer = from;
  }
  return out;
}
