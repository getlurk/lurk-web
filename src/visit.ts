import * as LIMITS from "./limits.ts";
import type { WireAnswer, WireHit } from "./wire.ts";

/**
 * The visit protocol. A visit starts
 * with a body of one hit and no `ref_hit_id`; once Lurk answers `context: "ready"`, later bodies name that hit. Lurk checks the
 * reference within one UTC day only, so a body never spans midnight UTC and the first body of a new day starts a new visit.
 * These functions decide; `queue.ts` sends.
 */
export interface Visit {
  /** The stored hit later bodies name; undefined until a first hit is answered `ready`. */
  ref?: string | undefined;
  /** The UTC day (`YYYY-MM-DD`) of `ref`. */
  day: string;
  /** Hits per body; halved by each deferred body. */
  size: number;
  deferrals: number;
  /** Nothing more is sent on this page load. */
  quiet: boolean;
}

export const dayOf = (hit: WireHit): string => hit.occurred_at.slice(0, 10);

/** How many of the waiting hits the next body holds. A waiting hit on another UTC day than the visit starts a new visit. */
export function batchLength(visit: Visit, waiting: readonly WireHit[]): number {
  const first = waiting[0];
  if (!first) return 0;
  if (visit.ref && dayOf(first) !== visit.day) visit.ref = undefined;
  if (!visit.ref) return 1;
  let n = 1;
  while (n < visit.size && n < waiting.length && dayOf(waiting[n] as WireHit) === visit.day) n++;
  return n;
}

/**
 * What the answer to a body means. `status` is the relay's HTTP status, 0 when the retries ran out. Answers the hits to put back at
 * the front of the queue.
 *
 * - 200 `ready`: a first hit becomes the visit's reference.
 * - 200 otherwise on a first hit: the site is off, the origin not allowed, a bot, or the name not declared; quiet for the page load.
 * - 200 otherwise on a later body: the hits go back, the oldest starts a new visit, and the batch size halves; quiet after four.
 * - 400, or the retries ran out: the body is dropped.
 * - Anything else (a refused key, a relay that stopped the visitor): quiet for the page load.
 */
export function settle(
  visit: Visit,
  hits: WireHit[],
  continued: boolean,
  status: number,
  answer: WireAnswer | undefined,
): WireHit[] {
  if (status === 200 && answer?.context === "ready") {
    const first = hits[0];
    if (!continued && first) {
      visit.ref = first.id;
      visit.day = dayOf(first);
    }
    return [];
  }
  if (status === 200 && continued && ++visit.deferrals < LIMITS.deferrals) {
    visit.ref = undefined;
    visit.size = Math.max(1, visit.size >> 1);
    return hits;
  }
  if (status !== 400 && status !== 0) visit.quiet = true;
  return [];
}
