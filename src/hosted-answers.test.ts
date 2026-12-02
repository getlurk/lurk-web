import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeHit } from "./capture.ts";
import { createQueue } from "./queue.ts";
import { answer, fakeRelay } from "./test-support/relay.ts";
import type { WireHit } from "./wire.ts";

// Section 13.4: stub responses independently of the door's CORS implementation.
const hit = (name: string) => makeHit(name, "/", undefined, 255) as WireHit;
const tick = () => vi.advanceTimersByTimeAsync(0);
const queue = (hosted = true) =>
  createQueue({
    url: "/collect",
    site: "wst_test",
    ...(hosted && { key: "public-test-key" }),
    size: 1,
    consent: () => false,
    debug: () => {},
  });

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("hosted answers (section 13.4)", () => {
  it("200 ready starts a visit and continues; a non-ready first answer goes quiet", async () => {
    const door = fakeRelay(answer("ready"), answer("ready"));
    const q = queue();
    q.add(hit("a"));
    await tick();
    q.add(hit("b"));
    await tick();
    expect(door.bodies()[1]?.ref_hit_id).toBe(door.bodies()[0]?.hits[0]?.id);
    const refused = fakeRelay(answer("deferred"));
    const quiet = queue();
    quiet.add(hit("a"));
    await tick();
    quiet.add(hit("b"));
    quiet.hide();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(refused.posts).toHaveLength(1);
    expect(refused.beacons).toHaveLength(0);
  });

  it.each([204, 403, 413])("%s stops for the page load after one request", async (status) => {
    const door = fakeRelay(new Response(null, { status }));
    const q = queue();
    q.add(hit("a"));
    await tick();
    q.add(hit("b"));
    q.reset();
    q.stop(false);
    q.hide();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(door.posts).toHaveLength(1);
    expect(door.beacons).toHaveLength(0);
  });

  it("400 drops the body and goes on", async () => {
    const door = fakeRelay(new Response(null, { status: 400 }));
    const q = queue();
    q.add(hit("a"));
    q.add(hit("b"));
    await tick();
    expect(door.bodies().map((b) => b.hits[0]?.name)).toEqual(["a", "b"]);
  });

  it.each([2, 120])(
    "429 retries three times, respects Retry-After %s capped at 60, then goes on",
    async (after) => {
      const door = fakeRelay(
        ...Array.from(
          { length: 4 },
          () => new Response(null, { status: 429, headers: { "retry-after": String(after) } }),
        ),
      );
      const q = queue();
      q.add(hit("a"));
      await tick();
      for (let n = 1; n <= 3; n++) {
        await vi.advanceTimersByTimeAsync(Math.min(after, 60) * 1000 - 1);
        expect(door.posts).toHaveLength(n);
        await vi.advanceTimersByTimeAsync(1);
        expect(door.posts).toHaveLength(n + 1);
      }
      expect(door.posts.every((p) => p.init.body === door.posts[0]?.init.body)).toBe(true);
      q.add(hit("b"));
      await tick();
      expect(door.posts).toHaveLength(5);
    },
  );

  it("503 retries after 1, 5 and 30 seconds, then drops the body and goes on", async () => {
    const door = fakeRelay(...Array.from({ length: 4 }, () => new Response(null, { status: 503 })));
    const q = queue();
    q.add(hit("a"));
    await tick();
    for (const [n, delay] of [1000, 5000, 30_000].entries()) {
      await vi.advanceTimersByTimeAsync(delay - 1);
      expect(door.posts).toHaveLength(n + 1);
      await vi.advanceTimersByTimeAsync(1);
      expect(door.posts).toHaveLength(n + 2);
    }
    expect(door.posts.every((p) => p.init.body === door.posts[0]?.init.body)).toBe(true);
    q.add(hit("b"));
    await tick();
    expect(door.posts).toHaveLength(5);
  });

  it("no readable answer retries once after 5 seconds per body, then quiet after two bodies", async () => {
    const door = fakeRelay("network", "network", "network", "network");
    const q = queue();
    q.add(hit("a"));
    q.add(hit("b"));
    q.add(hit("c"));
    await vi.advanceTimersByTimeAsync(4999);
    expect(door.posts).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(door.posts).toHaveLength(3);
    await vi.advanceTimersByTimeAsync(4999);
    expect(door.posts).toHaveLength(3);
    await vi.advanceTimersByTimeAsync(1);
    expect(door.posts).toHaveLength(4);
    expect(door.posts[0]?.init.body).toBe(door.posts[1]?.init.body);
    expect(door.posts[2]?.init.body).toBe(door.posts[3]?.init.body);
    expect(door.bodies().map((b) => b.hits[0]?.name)).toEqual(["a", "a", "b", "b"]);
    q.reset();
    q.stop(false);
    q.add(hit("d"));
    q.hide();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(door.posts).toHaveLength(4);
    expect(door.beacons).toHaveLength(0);
  });

  it.each([200, 400, 429, 503])(
    "a readable %s resets the consecutive unreadable-body count",
    async (status) => {
      const readable = status === 200 ? answer("ready") : new Response(null, { status });
      const door = fakeRelay("network", "network", readable, "network", "network");
      const q = queue();
      for (const name of ["a", "b", "c", "d"]) q.add(hit(name));
      await vi.advanceTimersByTimeAsync(120_000);
      expect(door.posts.length).toBeGreaterThan(5);
      expect(door.bodies().at(-1)?.hits[0]?.name).toBe("d");
    },
  );

  it("one unreadable attempt followed by ready keeps the body and starts the visit", async () => {
    const door = fakeRelay("network", answer("ready"));
    const q = queue();
    q.add(hit("a"));
    q.add(hit("b"));
    await vi.advanceTimersByTimeAsync(5000);
    expect(door.posts).toHaveLength(3);
    expect(door.posts[0]?.init.body).toBe(door.posts[1]?.init.body);
    expect(door.bodies()[2]?.ref_hit_id).toBe(door.bodies()[0]?.hits[0]?.id);
  });

  it("opt-out during the unreadable wait cancels the retry and waiting hits", async () => {
    const door = fakeRelay("network");
    const q = queue();
    q.add(hit("a"));
    q.add(hit("b"));
    await tick();
    q.stop(true);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(door.posts).toHaveLength(1);
  });

  it("relay network errors still get three retries per body and never use hosted quiet", async () => {
    const door = fakeRelay(...Array.from({ length: 8 }, () => "network" as const));
    const q = queue(false);
    for (const name of ["a", "b", "c"]) q.add(hit(name));
    await vi.advanceTimersByTimeAsync(72_000);
    expect(door.bodies().map((b) => b.hits[0]?.name)).toEqual([
      "a",
      "a",
      "a",
      "a",
      "b",
      "b",
      "b",
      "b",
      "c",
    ]);
  });
});
