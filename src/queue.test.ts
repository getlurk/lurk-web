import * as nodeTimers from "node:timers/promises";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeHit } from "./capture.ts";
import { createQueue } from "./queue.ts";
import { answer, fakeRelay } from "./test-support/relay.ts";
import type { WireHit } from "./wire.ts";

/**
 * The visit protocol and the transport, against a fake relay. Failure modes: a
 * second hit before the visit is known (Lurk defers a body of two without a reference); two requests at once; a body that spans
 * midnight UTC (deferred whole); a retry with new ids (counted twice) or without end; a deferred visit that keeps sending; a queue
 * or body that grows without bound; hits lost or sent twice when the page is hidden.
 */

const URL = "/api/lurk/collect";
const SITE = "wst_0abcdefghjkmnpqrstvwxyz0";
const hit = (name: string, properties?: Record<string, string>) =>
  makeHit(name, "/p", properties, 1_024) as WireHit;
const tick = () => vi.advanceTimersByTimeAsync(0);
const names = (hits: WireHit[]) => hits.map((h) => h.name);

let consenting = false;

function queue(size = 10, debug = vi.fn()) {
  return createQueue({ url: URL, site: SITE, size, debug, consent: () => consenting });
}

/** A response the test answers later, to hold a request open. */
function held() {
  let release: (response: Response) => void = () => {};
  const response = new Promise<Response>((done) => {
    release = done;
  });
  return { response, release };
}

beforeEach(() => {
  consenting = false;
  vi.useFakeTimers({ now: new Date("2026-11-14T10:00:00.000Z") });
  // happy-dom reports automation; an ordinary browser does not.
  Object.defineProperty(navigator, "webdriver", { configurable: true, value: false });
});
afterEach(() => {
  vi.useRealTimers();
  Reflect.deleteProperty(navigator, "webdriver");
});

describe("a visit", () => {
  it("starts with one hit and no reference, and waits for its answer before sending more", async () => {
    const first = held();
    const relay = fakeRelay(first.response);
    const q = queue();
    q.add(hit("a"));
    q.add(hit("b"));
    q.add(hit("c"));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(relay.bodies()).toHaveLength(1);
    expect(relay.bodies()[0]).toEqual({
      site_id: SITE,
      visitor: { webdriver: false, headless: false },
      hits: [expect.objectContaining({ name: "a" })],
    });
    first.release(answer("ready"));
    await vi.advanceTimersByTimeAsync(4_999);
    expect(relay.bodies()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    const [opening, next] = relay.bodies();
    expect(next?.ref_hit_id).toBe(opening?.hits[0]?.id);
    expect(names(next?.hits ?? [])).toEqual(["b", "c"]);
  });

  it("sends a full batch at once, and one request at a time", async () => {
    const second = held();
    const relay = fakeRelay(answer("ready"), second.response);
    const q = queue(2);
    q.add(hit("a"));
    await tick();
    q.add(hit("b"));
    q.add(hit("c"));
    await tick();
    q.add(hit("d"));
    q.add(hit("e"));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(relay.bodies().map((b) => names(b.hits))).toEqual([["a"], ["b", "c"]]);
    second.release(answer("ready"));
    await tick();
    expect(names(relay.bodies()[2]?.hits ?? [])).toEqual(["d", "e"]);
  });

  it("never puts two UTC days in one body, and starts a new visit on the new day", async () => {
    vi.setSystemTime(new Date("2026-11-14T23:59:58.000Z"));
    const relay = fakeRelay();
    const q = queue();
    q.add(hit("a"));
    await vi.advanceTimersByTimeAsync(1_000);
    q.add(hit("b"));
    await vi.advanceTimersByTimeAsync(2_000);
    q.add(hit("c"));
    await vi.advanceTimersByTimeAsync(20_000);
    const [a, b, c] = relay.bodies();
    expect(names(b?.hits ?? [])).toEqual(["b"]);
    expect(b?.ref_hit_id).toBe(a?.hits[0]?.id);
    expect(names(c?.hits ?? [])).toEqual(["c"]);
    expect(c?.ref_hit_id).toBeUndefined();
  });
});

describe("retries", () => {
  it("send the same body after 1, 5 and 30 seconds on a network error, 429 or 503, then drop it", async () => {
    const relay = fakeRelay(
      "network",
      new Response(null, { status: 503 }),
      new Response(null, { status: 429 }),
      "network",
    );
    const q = queue();
    q.add(hit("a"));
    await tick();
    await vi.advanceTimersByTimeAsync(999);
    expect(relay.posts).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(relay.posts).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(relay.posts).toHaveLength(3);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(relay.posts).toHaveLength(4);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(relay.posts).toHaveLength(4);
    expect(new Set(relay.posts.map((p) => p.init.body)).size).toBe(1);
    // The dropped hit never started the visit: the next one starts it.
    q.add(hit("b"));
    await tick();
    expect(relay.bodies()[4]?.ref_hit_id).toBeUndefined();
  });

  it("honour Retry-After, up to 60 seconds", async () => {
    const relay = fakeRelay(
      new Response(null, { status: 429, headers: { "retry-after": "2" } }),
      new Response(null, { status: 429, headers: { "retry-after": "120" } }),
    );
    const q = queue();
    q.add(hit("a"));
    await tick();
    await vi.advanceTimersByTimeAsync(1_999);
    expect(relay.posts).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(relay.posts).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(59_999);
    expect(relay.posts).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(relay.posts).toHaveLength(3);
  });
});

describe("answers", () => {
  it("a 400 drops the body and the visit goes on", async () => {
    const relay = fakeRelay(answer("ready"), new Response(null, { status: 400 }));
    const q = queue(1);
    q.add(hit("a"));
    await tick();
    q.add(hit("b"));
    await tick();
    q.add(hit("c"));
    await tick();
    const [a, , c] = relay.bodies();
    expect(names(c?.hits ?? [])).toEqual(["c"]);
    expect(c?.ref_hit_id).toBe(a?.hits[0]?.id);
  });

  it.each([
    ["deferred", () => answer("deferred")],
    ["502", () => new Response(null, { status: 502 })],
    ["204 (the relay stopped the visitor)", () => new Response(null, { status: 204 })],
  ])("a first hit answered %s makes the script quiet for the page load", async (_, first) => {
    const relay = fakeRelay(first());
    const q = queue();
    q.add(hit("a"));
    await tick();
    q.add(hit("b"));
    q.hide();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(relay.posts).toHaveLength(1);
    expect(relay.beacons).toHaveLength(0);
  });

  it("a deferred later batch goes back, its oldest hit starts a new visit, and the batch size halves", async () => {
    const relay = fakeRelay(answer("ready"), answer("deferred"));
    const q = queue(4);
    q.add(hit("a"));
    await tick();
    for (const name of ["b", "c", "d", "e"]) q.add(hit(name));
    await tick();
    await tick();
    const [, deferred, restart, next] = relay.bodies();
    expect(names(deferred?.hits ?? [])).toEqual(["b", "c", "d", "e"]);
    expect(names(restart?.hits ?? [])).toEqual(["b"]);
    expect(restart?.ref_hit_id).toBeUndefined();
    expect(names(next?.hits ?? [])).toEqual(["c", "d"]);
    expect(next?.ref_hit_id).toBe(restart?.hits[0]?.id);
  });

  it("four deferred batches make the script quiet", async () => {
    const ready = () => answer("ready");
    const deferred = () => answer("deferred");
    // Each deferred batch of one restarts the visit with that hit; the fourth deferral ends the page load.
    const relay = fakeRelay(
      ready(),
      deferred(),
      ready(),
      deferred(),
      ready(),
      deferred(),
      ready(),
      deferred(),
    );
    const q = queue(1);
    for (const name of ["a", "b", "c", "d", "e"]) {
      q.add(hit(name));
      await tick();
      await tick();
    }
    expect(relay.posts).toHaveLength(8);
    q.add(hit("f"));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(relay.posts).toHaveLength(8);
  });
});

describe("limits", () => {
  it("keep at most 100 waiting hits, dropping the oldest", async () => {
    const first = held();
    const relay = fakeRelay(first.response);
    const q = queue(50);
    q.add(hit("opening"));
    await tick();
    for (let i = 0; i < 105; i++) q.add(hit(`h${i}`));
    first.release(answer("ready"));
    await vi.advanceTimersByTimeAsync(60_000);
    const sent = relay
      .bodies()
      .slice(1)
      .flatMap((b) => names(b.hits));
    expect(sent).toHaveLength(100);
    expect(sent[0]).toBe("h5");
  });

  it("keep every body under 32 KiB, and drop a hit that alone is larger", async () => {
    const debug = vi.fn();
    const relay = fakeRelay();
    const q = queue(10, debug);
    q.add(hit("a"));
    await tick();
    const big = Object.fromEntries(
      Array.from({ length: 5 }, (_, i) => [`p${i}`, "x".repeat(1_000)]),
    );
    for (let i = 0; i < 10; i++) q.add(hit(`b${i}`, big));
    q.add(
      hit(
        "huge",
        Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`p${i}`, "€".repeat(1_024)])),
      ),
    );
    await vi.advanceTimersByTimeAsync(60_000);
    const later = relay.posts.slice(1);
    expect(later.length).toBeGreaterThan(1);
    for (const post of later)
      expect(new Blob([String(post.init.body)]).size).toBeLessThanOrEqual(32_768);
    expect(later.flatMap((p) => names(p.body.hits))).toEqual(
      Array.from({ length: 10 }, (_, i) => `b${i}`),
    );
    expect(debug).toHaveBeenCalledWith("too large");
  });
});

describe("a hidden page", () => {
  it("sends the visit's waiting hits with sendBeacon, once", async () => {
    const relay = fakeRelay();
    const q = queue();
    q.add(hit("a"));
    await tick();
    q.add(hit("b"));
    q.add(hit("c"));
    q.hide();
    await vi.advanceTimersByTimeAsync(60_000);
    const [beacon] = await relay.beaconBodies();
    expect(relay.beacons[0]?.url).toBe(URL);
    expect(relay.beacons[0]?.blob.type).toBe("application/json");
    expect(beacon?.ref_hit_id).toBe(relay.bodies()[0]?.hits[0]?.id);
    expect(names(beacon?.hits ?? [])).toEqual(["b", "c"]);
    expect(relay.posts).toHaveLength(1);
  });

  it("before the visit is known, sends no beacon: the first hit goes by fetch with keepalive", async () => {
    const first = held();
    const relay = fakeRelay(first.response);
    const q = queue();
    q.add(hit("a"));
    q.add(hit("b"));
    q.hide();
    await tick();
    expect(relay.beacons).toHaveLength(0);
    expect(relay.posts).toHaveLength(1);
    expect(relay.posts[0]?.init).toMatchObject({
      method: "POST",
      keepalive: true,
      headers: { "content-type": "application/json" },
    });
    // No `credentials` option: the default `same-origin` carries the relay's cookie.
    expect(relay.posts[0]?.init).not.toHaveProperty("credentials");
  });

  it("never starts a visit by beacon, even when a dropped hit leaves the next one on a new UTC day", async () => {
    vi.setSystemTime(new Date("2026-11-14T23:59:58.000Z"));
    const relay = fakeRelay();
    const q = queue();
    q.add(hit("a"));
    await tick();
    const huge = Object.fromEntries(
      Array.from({ length: 20 }, (_, i) => [`p${i}`, "€".repeat(1_024)]),
    );
    q.add(hit("huge", huge));
    await vi.advanceTimersByTimeAsync(2_500);
    q.add(hit("c"));
    q.hide();
    await tick();
    expect(relay.beacons).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(10_000);
    const last = relay.bodies().at(-1);
    expect(names(last?.hits ?? [])).toEqual(["c"]);
    expect(last?.ref_hit_id).toBeUndefined();
  });

  it("keeps beacons and keepalive requests under 64 KiB at once, and holds the rest", async () => {
    const relay = fakeRelay();
    const q = queue();
    q.add(hit("a"));
    await tick();
    const big = Object.fromEntries(
      Array.from({ length: 20 }, (_, i) => [`p${i}`, "x".repeat(1_000)]),
    );
    for (let i = 0; i < 5; i++) q.add(hit(`b${i}`, big));
    q.hide();
    const sizes = relay.beacons.map((b) => b.blob.size);
    expect(sizes.reduce((sum, n) => sum + n, 0)).toBeLessThanOrEqual(65_536);
    expect(sizes.length).toBeLessThan(5);
    // What waited goes out by itself once the counted bytes expire, with no new hit and no second hide; nothing is lost or sent
    // twice.
    await vi.advanceTimersByTimeAsync(4_999);
    expect(relay.posts).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(60_000);
    const beaconed = (await relay.beaconBodies()).flatMap((b) => names(b.hits));
    const posted = relay
      .bodies()
      .slice(1)
      .flatMap((b) => names(b.hits));
    expect([...beaconed, ...posted]).toEqual(["b0", "b1", "b2", "b3", "b4"]);
    expect(relay.bodies()[1]?.ref_hit_id).toBe(relay.bodies()[0]?.hits[0]?.id);
  });

  it("sends nothing held back by the keepalive budget once the visitor opted out", async () => {
    const relay = fakeRelay();
    const q = queue();
    q.add(hit("a"));
    await tick();
    const big = Object.fromEntries(
      Array.from({ length: 20 }, (_, i) => [`p${i}`, "x".repeat(1_000)]),
    );
    for (let i = 0; i < 5; i++) q.add(hit(`b${i}`, big));
    q.hide();
    const beacons = relay.beacons.length;
    q.stop(true);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(relay.posts).toHaveLength(1);
    expect(relay.beacons).toHaveLength(beacons);
  });

  it("says so when a beacon is refused and its fallback request fails", async () => {
    const debug = vi.fn();
    fakeRelay(answer("ready"), "network");
    Object.defineProperty(navigator, "sendBeacon", { configurable: true, value: () => false });
    const q = queue(10, debug);
    q.add(hit("a"));
    await tick();
    q.add(hit("b"));
    q.hide();
    await tick();
    expect(debug).toHaveBeenCalledWith("lost 1");
  });

  it("falls back to fetch with keepalive when sendBeacon refuses", async () => {
    const relay = fakeRelay();
    Object.defineProperty(navigator, "sendBeacon", { configurable: true, value: () => false });
    const q = queue();
    q.add(hit("a"));
    await tick();
    q.add(hit("b"));
    q.hide();
    await tick();
    expect(names(relay.bodies()[1]?.hits ?? [])).toEqual(["b"]);
    expect(relay.bodies()[1]?.ref_hit_id).toBe(relay.bodies()[0]?.hits[0]?.id);
  });
});

it("reports what the page saw of automation, and nothing else about the visitor", async () => {
  Object.defineProperty(navigator, "webdriver", { configurable: true, value: true });
  Object.defineProperty(navigator, "userAgent", {
    configurable: true,
    value: "Mozilla/5.0 HeadlessChrome/131.0",
  });
  const relay = fakeRelay();
  queue().add(hit("a"));
  await tick();
  expect(relay.bodies()[0]?.visitor).toEqual({ webdriver: true, headless: true });
  Reflect.deleteProperty(navigator, "userAgent");
});

describe("stop", () => {
  it("drops the waiting hits and the pending flush timer: nothing is sent after the opt-out", async () => {
    const relay = fakeRelay();
    const callbacks: (() => void)[] = [];
    const set = globalThis.setTimeout;
    vi.spyOn(globalThis, "setTimeout").mockImplementation(((fn: () => void, ms?: number) => {
      callbacks.push(fn);
      return set(fn, ms);
    }) as typeof setTimeout);
    const q = queue();
    q.add(hit("a"));
    await tick();
    q.add(hit("b"));
    expect(callbacks.length).toBeGreaterThan(0);
    q.stop(true);
    // Even if a captured timer callback were run by hand, nothing waits to be sent. (The `stopped` check in `flush` is not what this
    // proves: no path reaches it today.)
    for (const callback of callbacks) callback();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(relay.posts).toHaveLength(1);
    expect(relay.beacons).toHaveLength(0);
  });
});

describe("the consent answer", () => {
  it("is on every body made while the answer is true, first or later, and on none before", async () => {
    const relay = fakeRelay();
    const q = queue();
    q.add(hit("a"));
    await tick();
    consenting = true;
    q.add(hit("b"));
    await vi.advanceTimersByTimeAsync(5_000);
    consenting = false;
    q.add(hit("c"));
    await vi.advanceTimersByTimeAsync(5_000);
    expect(relay.bodies().map((b) => b.consent)).toEqual([undefined, true, undefined]);
    // `false` is never sent: the field is absent, not `false`.
    expect(relay.posts.map((p) => String(p.init.body).includes('"consent":false'))).toEqual([
      false,
      false,
      false,
    ]);
  });

  it("is on a body sent again after a failure, the same as the first try, and on a beacon", async () => {
    consenting = true;
    const relay = fakeRelay("network");
    const q = queue();
    q.add(hit("a"));
    await vi.advanceTimersByTimeAsync(1_000);
    expect(relay.bodies().map((b) => b.consent)).toEqual([true, true]);
    q.add(hit("b"));
    q.hide();
    expect((await relay.beaconBodies())[0]?.consent).toBe(true);
  });

  it("changes no byte of a body when never given", async () => {
    const relay = fakeRelay();
    queue().add(hit("a"));
    await tick();
    expect(Object.keys(relay.bodies()[0] ?? {})).toEqual(["site_id", "visitor", "hits"]);
  });
});

/**
 * A body made while consenting and sent again after the visitor withdrew, signed out or opted out (slice 5b, from the 5a review).
 * Core calls the queue's `reset()` on a changed answer and on `lurk.reset()`, and `stop(true)` on an opt-out. Failure modes: a retry
 * still says `consent: true`, so the relay sets a new cookie after the withdrawal deleted it (the retries last about a minute); a body
 * made before consent gains the field on a retry (pre-consent hits joined to an id); the answer to a consenting body that was on the
 * wire at the withdrawal leaves its new cookie behind.
 */
describe("a consenting body after a withdrawal, a reset or an opt-out", () => {
  let writes: string[] = [];
  beforeEach(() => {
    writes = [];
    vi.spyOn(document, "cookie", "set").mockImplementation((value) => {
      writes.push(value);
    });
  });

  it("is sent again without consent once the answer changed, with the same hits", async () => {
    consenting = true;
    const relay = fakeRelay("network", "network");
    const q = queue();
    q.add(hit("a"));
    await tick();
    // The withdrawal, as core does it: the answer changes, the visit is reset.
    consenting = false;
    q.reset();
    await vi.advanceTimersByTimeAsync(6_000);
    const [first, ...retries] = relay.bodies();
    expect(first?.consent).toBe(true);
    expect(retries.length).toBeGreaterThan(0);
    for (const retry of retries) {
      expect(retry).not.toHaveProperty("consent");
      expect(retry.hits).toEqual(first?.hits);
    }
  });

  it("is sent again without consent after a reset (sign-out), even while the page still consents", async () => {
    consenting = true;
    const relay = fakeRelay("network");
    const q = queue();
    q.add(hit("a"));
    await tick();
    q.reset();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(relay.bodies().map((b) => b.consent)).toEqual([true, undefined]);
  });

  it("never gains consent: a body made before the answer turned true is sent again without it", async () => {
    const relay = fakeRelay("network");
    const q = queue();
    q.add(hit("a"));
    await tick();
    consenting = true;
    q.reset();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(relay.bodies().map((b) => b.consent)).toEqual([undefined, undefined]);
    expect(writes).toEqual([]);
  });

  it.each([
    ["withdrawn", (q: ReturnType<typeof queue>) => q.reset()],
    ["opted out", (q: ReturnType<typeof queue>) => q.stop(true)],
  ])("on the wire when the visitor %s: its answer's cookie is deleted", async (_, change) => {
    consenting = true;
    const open = held();
    fakeRelay(open.response);
    const q = queue();
    q.add(hit("a"));
    await tick();
    consenting = false;
    change(q);
    expect(writes).toEqual([]);
    open.release(answer("ready"));
    await tick();
    expect(writes[0]).toBe("lurk_vid=;max-age=0;path=/");
  });

  it.each([
    ["an opt-out", (q: ReturnType<typeof queue>) => q.stop(true)],
    ["a withdrawal", (q: ReturnType<typeof queue>) => q.reset()],
  ])(
    "never rejects into the page when the cookie jar throws (a sandboxed frame): %s while a consenting body is on the wire",
    async (_, change) => {
      vi.spyOn(document, "cookie", "set").mockImplementation(() => {
        throw new Error("sandboxed");
      });
      const rejected: unknown[] = [];
      const onRejection = (reason: unknown) => rejected.push(reason);
      process.on("unhandledRejection", onRejection);
      try {
        consenting = true;
        const open = held();
        fakeRelay(open.response);
        const q = queue();
        q.add(hit("a"));
        await tick();
        change(q);
        open.release(answer("ready"));
        await tick();
        // Node reports an unhandled rejection after the microtasks of a real turn: Node's own timer, not the page's or a fake one.
        await nodeTimers.setTimeout(20);
        expect(rejected).toEqual([]);
      } finally {
        process.off("unhandledRejection", onRejection);
      }
    },
  );

  it("answered with nothing changed, or not consenting: the cookie is left alone", async () => {
    consenting = true;
    fakeRelay();
    const q = queue();
    q.add(hit("a"));
    await tick();
    consenting = false;
    const open = held();
    const later = fakeRelay(open.response);
    q.add(hit("b"));
    // The flush timer sends it: the visit is known.
    await vi.advanceTimersByTimeAsync(5_000);
    expect(later.bodies().map((b) => [b.hits[0]?.name, b.consent])).toEqual([["b", undefined]]);
    q.reset();
    open.release(answer("ready"));
    await tick();
    expect(writes).toEqual([]);
  });
});

describe("reset", () => {
  it("starts a new visit: the next body has no reference and its first hit says starts_new_context", async () => {
    const relay = fakeRelay();
    const q = queue();
    q.add(hit("a"));
    await tick();
    q.reset();
    q.add(hit("b"));
    q.add(hit("c"));
    await tick();
    expect(relay.bodies()[1]?.ref_hit_id).toBeUndefined();
    expect(relay.bodies()[1]?.hits).toEqual([
      expect.objectContaining({ name: "b", starts_new_context: true }),
    ]);
    await vi.advanceTimersByTimeAsync(5_000);
    // `c` continues the new visit: a flag beside a reference is refused by Lurk.
    expect(relay.bodies()[2]?.ref_hit_id).toBe(relay.bodies()[1]?.hits[0]?.id);
    expect(relay.bodies()[2]?.hits[0]).not.toHaveProperty("starts_new_context");
  });

  it("puts the flag on the oldest hit that waited through the reset, and on it only", async () => {
    const relay = fakeRelay();
    const q = queue();
    q.add(hit("a"));
    await tick();
    q.add(hit("b"));
    q.reset();
    q.add(hit("c"));
    await vi.advanceTimersByTimeAsync(5_000);
    expect(relay.bodies()[1]?.hits).toEqual([
      expect.objectContaining({ name: "b", starts_new_context: true }),
    ]);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(relay.bodies()[2]?.hits[0]).not.toHaveProperty("starts_new_context");
  });

  it("ignores the answer to a body that was on the wire when the visit was reset", async () => {
    const first = held();
    const relay = fakeRelay(first.response);
    const q = queue();
    q.add(hit("a"));
    await tick();
    q.reset();
    first.release(answer("ready"));
    await tick();
    q.add(hit("b"));
    await tick();
    expect(relay.bodies()[1]?.ref_hit_id).toBeUndefined();
    expect(relay.bodies()[1]?.hits[0]).toMatchObject({ name: "b", starts_new_context: true });
  });

  it("sends a plain first hit, with no flag, when nothing was reset", async () => {
    const relay = fakeRelay();
    queue().add(hit("a"));
    await tick();
    expect(relay.bodies()[0]?.hits[0]).not.toHaveProperty("starts_new_context");
  });
});

/**
 * Hosted collection: a site key, and Lurk's own host instead of a relay. Failure modes: a sender that still says `application/json`
 * (the browser then asks first with a preflight on every page, and `sendBeacon` cannot ask at all, so the hits of a closing page are
 * lost); the key missing from a later, a retried or a beaconed body (the door refuses it); `consent` or a visitor id sent (the door
 * refuses the body: hosted collection is anonymous); credentials sent to Lurk's host; a relay body that changes because the option
 * exists.
 */
describe("with a site key", () => {
  const HOSTED = "https://in.getlurk.com/w/collect";
  const KEY = "lurk_wk_live_0123456789abcdefghijklmnopqrstuvwxyzABCDEFG";
  const hosted = () =>
    createQueue({
      url: HOSTED,
      site: SITE,
      size: 10,
      debug: vi.fn(),
      consent: () => consenting,
      key: KEY,
    });

  it("puts the key on every body, first, later, retried and beaconed, and nothing else new", async () => {
    const relay = fakeRelay(answer("ready"), "network");
    const q = hosted();
    q.add(hit("a"));
    await tick();
    q.add(hit("b"));
    await vi.advanceTimersByTimeAsync(5_000);
    // Hosted unreadable answers wait five seconds before their single retry.
    await vi.advanceTimersByTimeAsync(5_000);
    q.add(hit("c"));
    q.hide();
    const bodies = [...relay.bodies(), ...(await relay.beaconBodies())];
    expect(bodies).toHaveLength(4);
    expect(Object.keys(bodies[0] ?? {})).toEqual(["key", "site_id", "visitor", "hits"]);
    for (const body of bodies.slice(1))
      expect(Object.keys(body)).toEqual(["key", "site_id", "ref_hit_id", "visitor", "hits"]);
    expect(bodies.every((body) => body.key === KEY)).toBe(true);
    // The retry is the same body, byte for byte.
    expect(relay.posts[2]?.init.body).toBe(relay.posts[1]?.init.body);
  });

  it("sends text/plain with fetch and with sendBeacon, so no preflight, and no credentials option", async () => {
    const relay = fakeRelay();
    const q = hosted();
    q.add(hit("a"));
    await tick();
    q.add(hit("b"));
    q.hide();
    expect(relay.posts[0]?.url).toBe(HOSTED);
    expect(relay.posts[0]?.init).toMatchObject({
      method: "POST",
      keepalive: true,
      headers: { "content-type": "text/plain" },
    });
    // The default `same-origin` sends no cookie to another origin.
    expect(relay.posts[0]?.init).not.toHaveProperty("credentials");
    expect(relay.beacons).toHaveLength(1);
    expect(relay.beacons[0]?.url).toBe(HOSTED);
    expect(relay.beacons[0]?.blob.type).toBe("text/plain");
  });

  it("never sends consent or a visitor id, even while the page's answer is true", async () => {
    consenting = true;
    const relay = fakeRelay();
    const q = hosted();
    q.add(hit("a"));
    await tick();
    q.add(hit("b"));
    q.hide();
    const sent = [
      ...relay.posts.map((p) => String(p.init.body)),
      ...(await Promise.all(relay.beacons.map((b) => b.blob.text()))),
    ];
    expect(sent).toHaveLength(2);
    for (const text of sent) {
      expect(text).not.toContain("consent");
      expect(text).not.toContain("visitor_id");
    }
  });

  it("leaves a relay's bodies and content type as they were when no key is given", async () => {
    consenting = true;
    const relay = fakeRelay();
    const q = createQueue({
      url: URL,
      site: SITE,
      size: 10,
      debug: vi.fn(),
      consent: () => consenting,
      key: undefined,
    });
    q.add(hit("a"));
    await tick();
    expect(Object.keys(relay.bodies()[0] ?? {})).toEqual(["site_id", "visitor", "hits", "consent"]);
    expect(relay.posts[0]?.init).toMatchObject({ headers: { "content-type": "application/json" } });
  });
});
