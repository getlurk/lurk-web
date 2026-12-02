import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeHit } from "./capture.ts";
import { createQueue } from "./queue.ts";
import { answer, fakeRelay } from "./test-support/relay.ts";
import type { WireHit } from "./wire.ts";

/**
 * The script's side of Lurk's clock window (wrap-up item 12 (c)). Lurk keeps a hit whose `occurred_at` is at most 12 hours before and
 * at most 5 minutes after its own clock when the request arrives; a stamp up to 5 minutes ahead is counted at the receipt
 * time, not at the stamp (Lurk's own `validateFreshWebHitTime`, tested with Lurk's own hit-time tests, which cannot be imported here). The window is Lurk's; the script's part is to send
 * the browser's own clock, to the millisecond, as taken when the hit happened, and the same on every retry. Failure modes: a stamp
 * Lurk cannot read (a refused hit); a clock "corrected" by the script, which would hide a browser that is outside the window; a
 * stamp taken at send time, which moves a hit that waited (or is retried) later in time and across midnight; a retry that restamps.
 */
const NOW = Date.parse("2026-11-14T10:00:00.000Z");
const SITE = "wst_0abcdefghjkmnpqrstvwxyz0";
const hitAt = (ms: number): WireHit => {
  vi.setSystemTime(ms);
  return makeHit("page_view", "/", undefined, 255) as WireHit;
};

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  Object.defineProperty(navigator, "webdriver", { configurable: true, value: false });
});
afterEach(() => {
  vi.useRealTimers();
  Reflect.deleteProperty(navigator, "webdriver");
});

describe("the stamp on a hit", () => {
  it("is the browser's clock as UTC to the millisecond, in the one form Lurk reads (24 characters, Z)", () => {
    for (const at of [NOW, NOW + 1, NOW + 999, Date.parse("2026-12-31T23:59:59.001Z")]) {
      const stamp = hitAt(at).occurred_at;
      expect(stamp).toBe(new Date(at).toISOString());
      expect(stamp).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
      expect(stamp.length).toBeLessThanOrEqual(24);
    }
  });

  it.each([
    ["exactly 12 hours behind Lurk's clock, the last instant kept", -12 * 60 * 60_000],
    ["one millisecond past 12 hours behind, the first one refused", -12 * 60 * 60_000 - 1],
    ["exactly 5 minutes ahead, the last instant kept", 5 * 60_000],
    ["one millisecond past 5 minutes ahead, the first one refused", 5 * 60_000 + 1],
  ])(
    "is sent as it is when the browser is %s: the script never moves it into the window",
    (_, skew) => {
      // The browser's clock is `skew` away from the clock Lurk will use (NOW); the script sees only its own.
      const stamp = hitAt(NOW + skew).occurred_at;
      expect(Date.parse(stamp) - NOW).toBe(skew);
    },
  );
});

describe("a hit that waits or is sent again", () => {
  it("keeps the instant it happened, not the instant it left the page", async () => {
    const relay = fakeRelay(answer("ready"));
    const q = createQueue({
      url: "/api/lurk/collect",
      site: SITE,
      size: 10,
      debug: vi.fn(),
      consent: () => false,
    });
    const first = hitAt(NOW);
    q.add(first);
    await vi.advanceTimersByTimeAsync(0);
    const second = hitAt(NOW + 1_000);
    q.add(second);
    await vi.advanceTimersByTimeAsync(10_000);
    const sent = relay.bodies().flatMap((b) => b.hits);
    expect(sent.map((h) => h.occurred_at)).toEqual([first.occurred_at, second.occurred_at]);
    expect(second.occurred_at).toBe(new Date(NOW + 1_000).toISOString());
  });

  it("is sent again with the same instant and id after a 503, on every retry (the waits of 1, 5 and 30 seconds are far inside the 5 minutes)", async () => {
    const relay = fakeRelay(
      new Response(null, { status: 503 }),
      new Response(null, { status: 503 }),
      new Response(null, { status: 503 }),
      answer("ready"),
    );
    const q = createQueue({
      url: "/api/lurk/collect",
      site: SITE,
      size: 10,
      debug: vi.fn(),
      consent: () => false,
    });
    const hit = hitAt(NOW);
    q.add(hit);
    await vi.advanceTimersByTimeAsync(60_000);
    const bodies = relay.bodies();
    expect(bodies).toHaveLength(4);
    for (const body of bodies) {
      expect(body.hits).toHaveLength(1);
      expect(body.hits[0]?.occurred_at).toBe(hit.occurred_at);
      expect(body.hits[0]?.id).toBe(hit.id);
    }
  });
});
