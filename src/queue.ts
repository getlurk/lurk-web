import * as LIMITS from "./limits.ts";
import { clearVisitorId } from "./privacy.ts";
import { batchLength, dayOf, settle, type Visit } from "./visit.ts";
import type { WireAnswer, WireBody, WireHit } from "./wire.ts";

/**
 * The transport. Hits wait in memory, never in storage. One request at a time:
 * a batch goes out when it is full, `flushSeconds` after the first hit waited, or when the page is hidden. A body that gets no
 * answer, 429 or 503 is sent again, with the same hit ids, after 1, 5 and 30 seconds (or the relay's `Retry-After`, up to 60), then
 * dropped. Hosted collection instead retries an unreadable answer once after 5 seconds, dropping the body and going quiet after two
 * such bodies in a row. When the page is hidden, waiting hits of the visit go out with `sendBeacon`, whose answer nobody reads.
 */
export interface QueueOptions {
  /** `<endpoint>/collect`. */
  url: string;
  site: string;
  size: number;
  debug: (message: string) => void;
  /** Whether the page's last `lurk.consent` answer is `true`; read when a body is made. */
  consent: () => boolean;
  /**
   * The site key of hosted collection, where the browser posts to Lurk's own host instead of a relay. With it every body carries `key`,
   * never `consent` (hosted collection is anonymous only), and both senders use `text/plain`, which a browser sends across origins
   * without asking first (no preflight). Without it the bytes are the relay's, unchanged.
   */
  key?: string | undefined;
}

export interface Queue {
  add(hit: WireHit): void;
  /** The page is hidden or going away. */
  hide(): void;
  /**
   * `true` (the visitor opted out): drops every waiting hit and sends nothing more, no retry and no put-back; `false` resumes. A
   * request already on the wire cannot be recalled.
   */
  stop(on: boolean): void;
  /** Forgets the visit. A new grant also drops anonymous hits still waiting to go to the relay. */
  reset(granted?: boolean): void;
}

const later = (seconds: number) => new Promise<void>((done) => setTimeout(done, seconds * 1000));

export function createQueue(options: QueueOptions): Queue {
  const key = options.key;
  const type = key ? "text/plain" : "application/json";
  const visit: Visit = { day: "", size: options.size, deferrals: 0, quiet: false };
  const visitor = {
    webdriver: navigator.webdriver === true,
    headless: /HeadlessChrome/.test(navigator.userAgent),
  };
  let waiting: WireHit[] = [];
  let busy = false;
  /** Hosted bodies dropped without a readable answer, reset by any readable response. */
  let unreadableBodies = 0;
  let stopped = false;
  /** A reset waits for the first hit of the next visit. */
  let fresh = false;
  /** Counts resets, so an answer to a body sent before one does not set the visit's reference. */
  let epoch = 0;
  /** A deferred batch from before the last grant must not reenter the queue. */
  let grantEpoch = 0;
  /** Bytes of keepalive requests and beacons the browser may still hold (it allows `LIMITS.keepaliveBytes` per page). */
  let inFlight = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const size = (json: string) => new Blob([json]).size;

  /** Takes the next body off the queue: as many hits as the visit allows, under the body size limit. */
  function take(): WireBody | undefined {
    for (let n = batchLength(visit, waiting); n > 0; ) {
      const hits = waiting.slice(0, n);
      // Only on a body that starts a visit: Lurk refuses the flag beside `ref_hit_id`.
      // `n` is at least 1, so `hits[0]` is a hit.
      if (fresh && !visit.ref) (hits[0] as WireHit).starts_new_context = true;
      const body: WireBody = {
        ...(key && { key }),
        site_id: options.site,
        ...(visit.ref && { ref_hit_id: visit.ref }),
        visitor,
        hits,
      };
      if (!key && options.consent()) body.consent = true;
      if (size(JSON.stringify(body)) <= LIMITS.bodyBytes) {
        waiting.splice(0, n);
        if (!visit.ref) fresh = false;
        return body;
      }
      if (n > 1) n--;
      else {
        waiting.shift();
        options.debug("too large");
        n = batchLength(visit, waiting);
      }
    }
    return undefined;
  }

  function post(json: string): Promise<Response | undefined> {
    const bytes = size(json);
    inFlight += bytes;
    return fetch(options.url, {
      method: "POST",
      body: json,
      keepalive: true,
      // No `credentials` option: the default, `same-origin`, sends and stores the relay's cookie (the relay is on the site's own origin)
      // and sends no cookie to Lurk's host in hosted collection.
      headers: { "content-type": type },
    })
      .catch(() => undefined)
      .finally(() => {
        inFlight -= bytes;
      });
  }

  /**
   * Sends one body until it is answered or the retries run out (status 0). A body made before a reset or a changed consent answer
   * (`generation` is no longer `epoch`) is sent without `consent`: the visitor withdrew, signed out or started over, so its retry must
   * not make the relay set the cookie again. The field is only ever taken away, never added: hits from before a consent are never
   * joined to a visitor id.
   */
  async function deliver(
    body: WireBody,
    generation: number,
  ): Promise<[number, (WireAnswer | undefined)?]> {
    for (let attempt = 0, unreadable = 0; ; ) {
      if (stopped) return [0];
      if (generation !== epoch) delete body.consent;
      const response = await post(JSON.stringify(body));
      if (key && !response) {
        if (unreadable++ === LIMITS.hostedUnreadableRetries) {
          visit.quiet = ++unreadableBodies >= LIMITS.hostedUnreadableBodies;
          return [0];
        }
        await later(LIMITS.hostedUnreadableSeconds);
        continue;
      }
      if (key && response) unreadableBodies = 0;
      if (response && response.status !== 429 && response.status !== 503) {
        const answer =
          response.status === 200
            ? ((await response.json().catch(() => undefined)) as WireAnswer | undefined)
            : undefined;
        return [response.status, answer];
      }
      if (attempt === LIMITS.retries) return [0];
      const after = Number(response?.headers.get("retry-after"));
      await later(
        after > 0
          ? Math.min(after, LIMITS.retryAfterSeconds)
          : (LIMITS.retrySeconds[attempt] ?? LIMITS.retryAfterSeconds),
      );
      attempt++;
    }
  }

  async function flush(): Promise<void> {
    clearTimeout(timer);
    timer = undefined;
    // Nothing is sent after an opt-out. A backstop: `stop(true)` also clears the timer and the waiting hits and `add` refuses while
    // stopped, so no path reaches this check today; it keeps a later change from sending after an opt-out.
    if (busy || stopped || visit.quiet) return;
    const body = take();
    if (!body) return;
    busy = true;
    const generation = epoch;
    const [status, answer] = await deliver(body, generation);
    busy = false;
    if (!stopped) {
      if (status !== 200 || answer?.context !== "ready")
        options.debug(`batch ${body.hits.length}: ${status === 200 ? "deferred" : status}`);
      if (generation >= grantEpoch) {
        const back = settle(visit, body.hits, body.ref_hit_id !== undefined, status, answer);
        if (generation !== epoch) visit.ref = undefined;
        waiting = visit.quiet ? [] : [...back, ...waiting].slice(-LIMITS.queued);
      }
      pump();
    }
    // A consenting body that left before the visitor withdrew, signed out or opted out may come back with a new cookie: delete it.
    // Only after a 200: the relay sets the cookie on no other answer. `clearVisitorId` catches its own throw (a frame that refuses
    // cookies), which matters here: `flush` runs as `void flush()`, so a throw would reject into the page.
    if (status === 200 && body.consent && (generation !== epoch || stopped)) clearVisitorId();
  }

  function pump(): void {
    if (busy || stopped || visit.quiet || waiting.length === 0) return;
    if (visit.ref && waiting.length < visit.size)
      timer ??= setTimeout(() => void flush(), LIMITS.flushSeconds * 1000);
    else void flush();
  }

  /**
   * `sendBeacon` always sends the cookies the browser holds for the endpoint, even on another origin (unlike `fetch`'s `same-origin`).
   * The relay is on the site's own origin and reads only its own `lurk_vid`; Lurk's hosted host sets no cookie.
   */
  function beacon(json: string, hits: number): void {
    try {
      if (navigator.sendBeacon(options.url, new Blob([json], { type }))) {
        // The page cannot see when a beacon is sent; its bytes count for one flush period.
        const bytes = size(json);
        inFlight += bytes;
        setTimeout(() => {
          inFlight -= bytes;
        }, LIMITS.flushSeconds * 1000);
        return;
      }
    } catch {}
    void post(json).then((response) => response || options.debug(`lost ${hits}`));
  }

  return {
    add(hit) {
      if (stopped || visit.quiet) return;
      waiting.push(hit);
      if (waiting.length > LIMITS.queued) waiting.shift();
      pump();
    },
    hide() {
      clearTimeout(timer);
      timer = undefined;
      if (stopped || visit.quiet) return;
      // Before the visit has a reference, the first hit goes the normal way: fetch(keepalive) outlives the page, and its answer is
      // read if the page comes back.
      if (!visit.ref) return void flush();
      while (visit.ref && waiting[0] && dayOf(waiting[0]) === visit.day) {
        const body = take();
        if (!body) continue;
        const json = JSON.stringify(body);
        // A beacon never starts a visit (its answer is not read), and the browser's keepalive budget is never overdrawn: such a
        // body goes back to the queue.
        if (!body.ref_hit_id || inFlight + size(json) > LIMITS.keepaliveBytes) {
          waiting.unshift(...body.hits);
          break;
        }
        beacon(json, body.hits.length);
      }
      // A new UTC day started a new visit: its first hit goes the normal way too. Hits held back by the budget go out by the flush
      // timer, once the beacons' counted bytes have expired. If the page closes first they are lost: counts are a lower bound.
      if (!visit.ref) void flush();
      else if (waiting.length > 0)
        timer = setTimeout(() => void flush(), LIMITS.flushSeconds * 1000);
    },
    reset(granted) {
      visit.ref = undefined;
      fresh = true;
      epoch++;
      if (granted && !key) {
        waiting = [];
        grantEpoch = epoch;
      }
    },
    stop(on) {
      stopped = on;
      if (!on) return;
      clearTimeout(timer);
      timer = undefined;
      waiting = [];
    },
  };
}
