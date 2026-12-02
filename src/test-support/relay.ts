import { vi } from "vitest";
import type { WireAnswer, WireBody } from "../wire.ts";

/** A relay's 200 answer with the given context. */
export function answer(context: WireAnswer["context"]): Response {
  const ready = context === "ready";
  const counts = { accepted: ready ? 1 : 0, duplicates: 0, rejected: 0, ignored: 0 };
  return Response.json({ ...counts, deferred: ready ? 0 : 1, context });
}

type Step = Response | Promise<Response> | "network";

/**
 * A fake relay in place of `fetch` and `navigator.sendBeacon`: it answers each request with the next scripted step (a response, a
 * promise of one to hold the request open, or "network" for a failed request), then `ready`. It keeps every body it received.
 */
export function fakeRelay(...steps: Step[]) {
  const posts: { url: string; init: RequestInit; body: WireBody }[] = [];
  const beacons: { url: string; blob: Blob }[] = [];
  const fetch = vi.fn(async (url: string, init: RequestInit) => {
    posts.push({ url, init, body: JSON.parse(String(init.body)) as WireBody });
    const step = steps.shift() ?? answer("ready");
    if (step === "network") throw new TypeError("Failed to fetch");
    return step;
  });
  vi.stubGlobal("fetch", fetch);
  Object.defineProperty(navigator, "sendBeacon", {
    configurable: true,
    value: vi.fn((url: string, blob: Blob) => {
      beacons.push({ url, blob });
      return true;
    }),
  });
  return {
    posts,
    bodies: () => posts.map((p) => p.body),
    beaconBodies: () =>
      Promise.all(beacons.map(async (b) => JSON.parse(await b.blob.text()) as WireBody)),
    beacons,
  };
}
