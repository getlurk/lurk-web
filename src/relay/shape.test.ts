import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Lurk } from "../index.ts";
import { fakeRelay } from "../test-support/relay.ts";
import type { WireBody } from "../wire.ts";
import { parseWireBody } from "./body.ts";

/**
 * The relay's strict shape (`body.ts`) against the bodies the real script sends. Failure mode: the script gains a field or a property
 * (a landing value, an automatic event, a reset) that the relay's shape does not name, so every such body is answered 400 and nothing
 * is counted. Each body is driven through the real `lurk` object in a page, with every hit field the script can send.
 */

const tick = () => vi.advanceTimersByTimeAsync(0);
const { pushState, replaceState } = history;

function click(href: string) {
  const link = document.createElement("a");
  link.href = href;
  document.body.append(link);
  link.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  link.remove();
}

beforeEach(() => {
  vi.useFakeTimers({ now: new Date("2026-11-14T10:00:00.000Z") });
  Object.defineProperty(navigator, "webdriver", { configurable: true, value: false });
  localStorage.clear();
  history.replaceState(
    null,
    "",
    "/pricing?utm_source=news&utm_medium=email&utm_campaign=Spring&gclid=g1&fbclid=f1#top",
  );
  Object.defineProperty(document, "referrer", {
    configurable: true,
    value: "https://news.example/read/1?id=7",
  });
});

afterEach(() => {
  history.pushState = pushState;
  history.replaceState = replaceState;
  Reflect.deleteProperty(document, "referrer");
  Reflect.deleteProperty(navigator, "webdriver");
  vi.useRealTimers();
});

it("every body the script sends is exactly the relay's shape", async () => {
  const relay = fakeRelay();
  vi.resetModules();
  const { lurk } = (await import("../index.ts")) as { lurk: Lurk };
  lurk.init({ site: "wst_1", outboundLinks: true, fileDownloads: true, batchSize: 50 });
  await tick();
  click("https://other.example/away");
  click("https://shop.example/files/report.pdf");
  lurk.track("signup", { plan: "pro", seats: 3, trial: false });
  history.pushState(null, "", "/docs");
  lurk.reset();
  lurk.page("/after-reset");
  await vi.advanceTimersByTimeAsync(10_000);
  lurk.consent(true);
  lurk.page("/after-consent");
  await vi.advanceTimersByTimeAsync(10_000);

  const bodies = [...relay.bodies(), ...(await relay.beaconBodies())];
  const hits = bodies.flatMap((body) => body.hits);
  // The run covers every field the script can put on a hit, so a new one cannot slip past this test.
  const fields = new Set(hits.flatMap((hit) => Object.keys(hit)));
  expect([...fields].sort()).toEqual(
    [
      "click_ids",
      "id",
      "name",
      "occurred_at",
      "path",
      "properties",
      "referrer",
      "starts_new_context",
      "utm_campaign",
      "utm_medium",
      "utm_source",
    ].sort(),
  );
  expect(new Set(hits.map((hit) => hit.name))).toEqual(
    new Set(["page_view", "outbound_link", "file_download", "signup"]),
  );
  expect(bodies.some((body) => body.ref_hit_id !== undefined)).toBe(true);
  // The one body field the script adds after `lurk.consent(true)`, and only on the bodies after it.
  expect(bodies.filter((body) => "consent" in body).map((body) => body.hits[0]?.path)).toEqual([
    "/after-consent",
  ]);
  for (const body of bodies) {
    const parsed = parseWireBody(new TextEncoder().encode(JSON.stringify(body)));
    expect(parsed).toEqual(body as WireBody);
  }
});

describe("the consent field", () => {
  const body = (extra: Record<string, unknown>) =>
    new TextEncoder().encode(
      JSON.stringify({
        site_id: "wst_1",
        visitor: { webdriver: false, headless: false },
        hits: [{ id: "a", occurred_at: "2026-11-14T10:00:00.000Z", name: "page_view", path: "/" }],
        ...extra,
      }),
    );

  it("is taken only as true, or absent", () => {
    expect(parseWireBody(body({ consent: true }))?.consent).toBe(true);
    expect(parseWireBody(body({}))).not.toBeNull();
  });

  it.each([
    ["false", false],
    ["null", null],
    ["the string true", "true"],
    ["1", 1],
    ["an object", { given: true }],
  ])("refuses the whole body when it is %s", (_, consent) => {
    expect(parseWireBody(body({ consent }))).toBeNull();
  });
});
