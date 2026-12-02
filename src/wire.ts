/**
 * What the script posts to `<endpoint>/collect`, and the answer it reads back. The relay helper takes this body, adds what only a
 * server knows (the visitor's IP address, user agent and country, the origin, the mode, the consent) and sends Lurk's `web.collect`.
 * Field names are the wire's: snake_case, the same as `web.collect`'s where both have the field. Lurk's hosted collector takes the
 * same body with the site key in `key`, and adds those values itself from the request.
 */

export type WirePropertyValue = string | number | boolean;

/** One hit, as `web.collect` takes it. */
export interface WireHit {
  /** Made once on the page, sent again unchanged on a retry. */
  id: string;
  /** The browser clock, UTC, millisecond precision. */
  occurred_at: string;
  name: string;
  /** The path only: no query, no fragment. */
  path: string;
  referrer?: string;
  utm_source?: string;
  utm_medium?: string;
  utm_campaign?: string;
  click_ids?: { kind: string; value: string }[];
  properties?: Record<string, WirePropertyValue>;
  starts_new_context?: boolean;
}

/** The body of one request from the script to the relay, or to Lurk's hosted collector. */
export interface WireBody {
  /**
   * Hosted collection only: the site's public site key (`lurk_wk_...`). A body to a relay never has it, so its bytes are what they
   * always were. A hosted body never has `consent`.
   */
  key?: string;
  site_id: string;
  /** A hit of this visit that Lurk stored. Without it the body holds exactly one hit, which starts a visit. */
  ref_hit_id?: string;
  /** What the page saw; Lurk decides what is a bot. */
  visitor: { webdriver: boolean; headless: boolean };
  hits: WireHit[];
  /**
   * Only ever `true`: the page called `lurk.consent(true)` and has not withdrawn it. A page that never consented sends no such field,
   * so its bodies are the bytes they always were. The relay decides whether it keeps a visitor id (mode `full`, tier on).
   */
  consent?: true;
}

/** The relay's answer on 200: Lurk's counts, nothing else. */
export interface WireAnswer {
  accepted: number;
  duplicates: number;
  rejected: number;
  deferred: number;
  ignored: number;
  /** `ready`: a later body of this visit may name one of these hits in `ref_hit_id`. */
  context: "ready" | "deferred";
}

/** The path under the endpoint that takes a body. */
export const COLLECT_PATH = "/collect";
