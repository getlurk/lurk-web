import { makeHit } from "./capture.ts";
import { landing } from "./landing.ts";
import * as LIMITS from "./limits.ts";
import { clearVisitorId, privacySignal, storedOptOut, storeOptOut } from "./privacy.ts";
import { createQueue, type Queue } from "./queue.ts";
import { COLLECT_PATH, type WireHit } from "./wire.ts";

/**
 * `@getlurk/web`: page views and custom events from the browser, sent to a relay on the site's own domain. Every function is safe to
 * call at any time: before `init`, twice, on the server, or for a visitor who is not counted. None of them throws and none returns a
 * promise.
 */

export interface LurkConfig {
  /** The site's id from the dashboard. */
  site: string;
  /** Where the relay lives. Default `/api/lurk`. With `key`, Lurk's hosted collector: an absolute URL. */
  endpoint?: string | undefined;
  /**
   * The site key, for hosted collection without a relay: the browser posts to Lurk's own host with this public key, anonymous only
   * (`consent` sends nothing more). Without it the script talks to a relay, as before.
   */
  key?: string | undefined;
  /** `auto` (the default) sends a page view at `init`; `manual` leaves every page view to `lurk.page()`. */
  pageViews?: "auto" | "manual" | undefined;
  /** Set false when starting after a client-side navigation and the document referrer is no longer relevant. */
  captureReferrer?: boolean;
  /** Send `outbound_link` (property `host`) on a click on a link to another host. Default false: the site must declare the event. */
  outboundLinks?: boolean;
  /** Send `file_download` (properties `file_path`, `file_ext`) on a click on a link to a known file type. Default false. */
  fileDownloads?: boolean;
  /** Hits per request, 1 to 50, default 10. Never above the project's batch size: Lurk defers a larger batch whole. */
  batchSize?: number;
  /** The project's property value length, 1 to 1,024, default 255: a longer string value is cut to it. */
  maxValueLength?: number;
  /** Print each hit or batch the script drops or Lurk defers to the console. */
  debug?: boolean;
}

export type LurkProperties = Record<string, string | number | boolean>;

export interface Lurk {
  init(config: LurkConfig): void;
  /** A page view of `path`, or of the current page. */
  page(path?: string): void;
  track(name: string, properties?: LurkProperties): void;
  /**
   * `true` (the default) stops counting this visitor on this and later page loads: waiting hits are dropped and nothing more is
   * sent, not even a retry. A request already on the wire cannot be recalled. `false` undoes it.
   */
  optout(on?: boolean): void;
  /**
   * The visitor's answer. `true` makes every body to a relay say so (`consent: true`; never with `key`), which lets a relay in mode `full` keep a visitor id; a
   * changed answer starts a new visit. A grant drops anonymous hits still waiting to go to the relay.
   * `false` (and any other value) sends nothing and deletes the cookie `lurk_vid`. A page that
   * never calls it sends exactly what it sent before.
   */
  consent(given: boolean): void;
  /** Forgets the current visit: the next hit starts a new one. For logout. */
  reset(): void;
}

/**
 * Starts the automatic events of `LurkConfig`. The ESM entry passes `watchLinks` (`auto.ts`); the script tag file passes a loader of
 * the second file `auto.js`, so its size budget holds nothing a page that did not ask for them pays for.
 */
export type Automatic = (
  outboundLinks: boolean,
  fileDownloads: boolean,
  track: (name: string, properties: LurkProperties) => void,
) => void;

let queue: Queue | undefined;
let valueLength: number = LIMITS.valueLength;
let optedOut = false;
let consented = false;
let first: Partial<WireHit> | undefined;
let say: (message: string) => void = () => {};

const between = (value: unknown, low: number, high: number, fallback: number): number =>
  Number.isInteger(value) ? Math.min(high, Math.max(low, value as number)) : fallback;

function send(name: unknown, path: string, properties?: unknown): void {
  if (!queue || optedOut) return;
  const hit = makeHit(name, path, properties, valueLength, say);
  // A dropped hit's reason (`bad name x`, `bad path /x`, `too many properties`, ...) says it was dropped.
  if (typeof hit === "string") say(hit);
  else {
    // The landing URL and the referrer belong to the first page view of the page load, once.
    if (name === "page_view") {
      Object.assign(hit, first);
      first = undefined;
    }
    queue.add(hit);
  }
}

export const createLurk = (automatic: Automatic): Lurk => ({
  init(config) {
    try {
      if (queue || typeof window === "undefined" || typeof config?.site !== "string") return;
      if (privacySignal() || storedOptOut()) return clearVisitorId();
      // biome-ignore lint/suspicious/noConsole: `debug: true` asks for the console; nothing is printed without it
      say = config.debug ? (message) => console.warn(`[lurk] ${message}`) : say;
      valueLength = between(config.maxValueLength, 1, LIMITS.valueLengthMax, LIMITS.valueLength);
      queue = createQueue({
        url: `${(config.endpoint || "/api/lurk").replace(/\/$/, "")}${COLLECT_PATH}`,
        site: config.site,
        key: config.key,
        size: between(config.batchSize, 1, LIMITS.batchSizeMax, LIMITS.batchSize),
        debug: say,
        consent: () => consented,
      });
      const hide = () => queue?.hide();
      addEventListener("pagehide", hide);
      addEventListener("visibilitychange", () => {
        if (document.visibilityState === "hidden") hide();
      });
      first = landing(config.captureReferrer !== false);
      if (config.outboundLinks || config.fileDownloads)
        automatic(
          config.outboundLinks === true,
          config.fileDownloads === true,
          (name, properties) => send(name, location.pathname, properties),
        );
      if (config.pageViews !== "manual") {
        let path = location.pathname;
        const moved = () => {
          try {
            if (location.pathname === path) return;
            path = location.pathname;
            send("page_view", path);
          } catch {}
        };
        for (const key of ["pushState", "replaceState"] as const) {
          const original = history[key];
          history[key] = function (this: History, ...args: Parameters<History[typeof key]>) {
            const result = original.apply(this, args);
            moved();
            return result;
          };
        }
        addEventListener("popstate", moved);
        send("page_view", path);
      }
    } catch {}
  },
  page(path) {
    try {
      send("page_view", typeof path === "string" ? path : location.pathname);
    } catch {}
  },
  track(name, properties) {
    try {
      send(name, location.pathname, properties);
    } catch {}
  },
  consent(given) {
    try {
      const on = given === true;
      // A grant also discards queued anonymous hits so they cannot open the consented visit.
      if (on !== consented) queue?.reset(on);
      consented = on;
      if (!on) clearVisitorId();
    } catch {}
  },
  // A hit made before the reset that still waits becomes the first hit of the new visit (it carries `starts_new_context`).
  reset() {
    try {
      queue?.reset();
      clearVisitorId();
    } catch {}
  },
  optout(on = true) {
    try {
      optedOut = on;
      storeOptOut(on);
      queue?.stop(on);
      if (on) clearVisitorId();
    } catch {}
  },
});
