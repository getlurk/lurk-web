import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AUTO_INTEGRITY } from "./test-support/auto-integrity.ts";
import { fakeRelay } from "./test-support/relay.ts";

/**
 * The script tag file. Failure modes: `window.lurk` missing, so a page's own calls
 * throw; the tag's `data-` attributes ignored, so a script tag install counts nothing or the wrong site; a tag without a site
 * counting anyway.
 */

function load(attributes: Record<string, string>) {
  const script = document.createElement("script");
  for (const [name, value] of Object.entries(attributes)) script.setAttribute(name, value);
  Object.defineProperty(document, "currentScript", { configurable: true, value: script });
  vi.resetModules();
  return import("./tag.ts");
}

beforeEach(() => {
  vi.useFakeTimers();
  Object.defineProperty(navigator, "webdriver", { configurable: true, value: false });
});
afterEach(() => {
  Reflect.deleteProperty(document, "currentScript");
  Reflect.deleteProperty(navigator, "webdriver");
  vi.useRealTimers();
});

it("sets window.lurk and starts from its data- attributes", async () => {
  const relay = fakeRelay();
  await load({ "data-site": "wst_1", "data-endpoint": "/t", "data-batch-size": "1" });
  await vi.advanceTimersByTimeAsync(0);
  expect(typeof window.lurk.track).toBe("function");
  expect(relay.posts[0]?.url).toBe("/t/collect");
  expect(relay.bodies()[0]?.site_id).toBe("wst_1");
  window.lurk.track("signup");
  await vi.advanceTimersByTimeAsync(0);
  expect(relay.bodies()[1]?.hits.map((h) => h.name)).toEqual(["signup"]);
});

it("with data-key posts to the collector's absolute endpoint with the key, as text/plain", async () => {
  const relay = fakeRelay();
  await load({
    "data-site": "wst_1",
    "data-key": "lurk_wk_live_tag",
    "data-endpoint": "https://in.getlurk.com/w",
  });
  await vi.advanceTimersByTimeAsync(0);
  expect(relay.posts[0]?.url).toBe("https://in.getlurk.com/w/collect");
  expect(relay.bodies()[0]).toMatchObject({ key: "lurk_wk_live_tag", site_id: "wst_1" });
  expect(relay.posts[0]?.init.headers).toEqual({ "content-type": "text/plain" });
});

it("without data-key sends the relay's body and content type", async () => {
  const relay = fakeRelay();
  await load({ "data-site": "wst_1", "data-endpoint": "/t" });
  await vi.advanceTimersByTimeAsync(0);
  expect(relay.bodies()[0]).not.toHaveProperty("key");
  expect(relay.posts[0]?.init.headers).toEqual({ "content-type": "application/json" });
});

it("with data-page-views=manual sends no page view by itself", async () => {
  const relay = fakeRelay();
  await load({ "data-site": "wst_1", "data-page-views": "manual" });
  await vi.advanceTimersByTimeAsync(10_000);
  expect(relay.posts).toHaveLength(0);
});

it("without data-site starts nothing", async () => {
  const relay = fakeRelay();
  await load({});
  await vi.advanceTimersByTimeAsync(10_000);
  expect(relay.posts).toHaveLength(0);
  expect(typeof window.lurk.init).toBe("function");
});

/** The scripts the tag adds to the page, caught before the DOM would try to load them. */
const added: HTMLScriptElement[] = [];
beforeEach(() => {
  added.length = 0;
  vi.spyOn(document.head, "append").mockImplementation((...nodes) => {
    for (const node of nodes) if (node instanceof HTMLScriptElement) added.push(node);
  });
});

it("adds the second file, beside itself, only when an automatic event is asked for", async () => {
  fakeRelay();
  await load({ "data-site": "wst_1", src: "https://shop.example/api/lurk/script.js" });
  expect(added).toHaveLength(0);
  for (const attributes of [{ "data-outbound-links": "true" }, { "data-file-downloads": "true" }]) {
    added.length = 0;
    await load({
      "data-site": "wst_1",
      src: "https://shop.example/api/lurk/script.js",
      ...attributes,
    });
    expect(added).toHaveLength(1);
    const [file] = added;
    expect(file?.src).toBe("https://shop.example/api/lurk/auto.js");
    expect(file?.async).toBe(true);
    // A relay's tag (or a copy on a host that sends no CORS header) adds it as before: a hash would make the browser refuse it.
    expect(file?.hasAttribute("integrity")).toBe(false);
    expect(file?.hasAttribute("crossorigin")).toBe(false);
    expect(file?.dataset).toMatchObject({
      outboundLinks: String("data-outbound-links" in attributes),
      fileDownloads: String("data-file-downloads" in attributes),
    });
  }
});

it("with data-key adds the second file with the hash it was built with, so the browser runs no other bytes", async () => {
  fakeRelay();
  await load({
    "data-site": "wst_1",
    "data-key": "lurk_wk_live_tag",
    "data-endpoint": "https://in.getlurk.com/w",
    "data-outbound-links": "true",
    src: "https://in.getlurk.com/w/0.1.2/lurk.js",
  });
  expect(added).toHaveLength(1);
  const [file] = added;
  expect(file?.src).toBe("https://in.getlurk.com/w/0.1.2/auto.js");
  // `anonymous` lets the browser check the hash of a file from another origin. The real hash against the real file:
  // `scripts/size.ts` and the browser specs.
  expect(file?.integrity).toBe(AUTO_INTEGRITY);
  expect(file?.crossOrigin).toBe("anonymous");
});

it("does not add it for a visitor who is not counted", async () => {
  Object.defineProperty(navigator, "globalPrivacyControl", { configurable: true, value: true });
  fakeRelay();
  await load({
    "data-site": "wst_1",
    "data-outbound-links": "true",
    src: "https://shop.example/api/lurk/script.js",
  });
  Reflect.deleteProperty(navigator, "globalPrivacyControl");
  expect(added).toHaveLength(0);
});

it.each([
  ["globalPrivacyControl", true],
  ["doNotTrack", "1"],
])(
  "hosted mode with %s sends nothing at all, including after consent or pagehide",
  async (name, value) => {
    Object.defineProperty(navigator, name, { configurable: true, value });
    const door = fakeRelay();
    try {
      await load({
        "data-site": "wst_1",
        "data-key": "public-test-key",
        "data-outbound-links": "true",
        src: "https://in.getlurk.com/w/0.1.2/lurk.js",
      });
      window.lurk.consent(true);
      window.lurk.track("later");
      window.dispatchEvent(new Event("pagehide"));
      expect(door.posts).toHaveLength(0);
      expect(door.beacons).toHaveLength(0);
      expect(added).toHaveLength(0);
    } finally {
      Reflect.deleteProperty(navigator, name);
    }
  },
);
