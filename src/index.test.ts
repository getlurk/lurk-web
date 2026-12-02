import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Lurk } from "./index.ts";
import { answer, fakeRelay } from "./test-support/relay.ts";

/**
 * The public object. Failure modes: anything sent, stored or
 * listened for when the browser sends GPC or DNT or the visitor opted out; an opt-out that does not hold; a call that throws (before
 * `init`, twice, with bad input); a config number outside its range reaching the wire.
 */

let lurk: Lurk;
const listeners: [string, EventListenerOrEventListenerObject][] = [];
const tick = () => vi.advanceTimersByTimeAsync(0);
const nav = (key: string, value: unknown) =>
  Object.defineProperty(navigator, key, { configurable: true, value });

beforeEach(async () => {
  vi.useFakeTimers({ now: new Date("2026-11-14T10:00:00.000Z") });
  nav("webdriver", false);
  localStorage.clear();
  const add = window.addEventListener.bind(window);
  vi.spyOn(window, "addEventListener").mockImplementation((type, listener, options) => {
    if (listener) listeners.push([type, listener]);
    add(type, listener, options);
  });
  vi.resetModules();
  ({ lurk } = await import("./index.ts"));
});

afterEach(() => {
  for (const [type, listener] of listeners.splice(0)) window.removeEventListener(type, listener);
  for (const key of ["webdriver", "globalPrivacyControl", "doNotTrack"])
    Reflect.deleteProperty(navigator, key);
  vi.useRealTimers();
});

describe("init", () => {
  it("sends one page view of the current path to the relay's collect route", async () => {
    const relay = fakeRelay();
    lurk.init({ site: "wst_1" });
    await tick();
    expect(relay.posts[0]?.url).toBe("/api/lurk/collect");
    expect(relay.bodies()[0]).toMatchObject({
      site_id: "wst_1",
      hits: [{ name: "page_view", path: "/pricing" }],
    });
  });

  it("uses the endpoint it is given, with or without a trailing slash", async () => {
    const relay = fakeRelay();
    lurk.init({ site: "wst_1", endpoint: "https://shop.example/t/" });
    await tick();
    expect(relay.posts[0]?.url).toBe("https://shop.example/t/collect");
  });

  it("with manual page views sends nothing until lurk.page, which sends the path only", async () => {
    const relay = fakeRelay();
    lurk.init({ site: "wst_1", pageViews: "manual" });
    await tick();
    expect(relay.posts).toHaveLength(0);
    lurk.page("/docs/start?utm_source=x#install");
    await tick();
    expect(relay.bodies()[0]?.hits[0]).toMatchObject({ name: "page_view", path: "/docs/start" });
  });

  it("counts once when called twice, and not at all without a site", async () => {
    const relay = fakeRelay();
    lurk.init({} as never);
    lurk.init({ site: "wst_1" });
    lurk.init({ site: "wst_2" });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(relay.bodies().map((b) => b.site_id)).toEqual(["wst_1"]);
  });

  it("clamps batchSize to 1..50 and maxValueLength to 1..1,024", async () => {
    const relay = fakeRelay();
    lurk.init({ site: "wst_1", batchSize: 500, maxValueLength: 5_000 });
    await tick();
    for (let i = 0; i < 60; i++) lurk.track("click", i === 0 ? { note: "x".repeat(2_000) } : {});
    await tick();
    expect(relay.bodies()[1]?.hits).toHaveLength(50);
    expect(relay.bodies()[1]?.hits[0]?.properties?.note).toHaveLength(1_024);
  });

  it("cuts string values to maxValueLength", async () => {
    const relay = fakeRelay();
    lurk.init({ site: "wst_1", batchSize: 0, maxValueLength: 10 });
    await tick();
    lurk.track("click", { note: "x".repeat(300) });
    await tick();
    expect(relay.bodies()[1]?.hits[0]?.properties?.note).toBe("x".repeat(10));
  });

  it("listens for the page being hidden and sends waiting hits by beacon", async () => {
    const relay = fakeRelay();
    lurk.init({ site: "wst_1" });
    await tick();
    lurk.track("click");
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
    document.dispatchEvent(new Event("visibilitychange", { bubbles: true }));
    Reflect.deleteProperty(document, "visibilityState");
    const [beacon] = await relay.beaconBodies();
    expect(beacon?.hits.map((h) => h.name)).toEqual(["click"]);
    window.dispatchEvent(new Event("pagehide"));
    expect(relay.beacons).toHaveLength(1);
  });
});

describe("a visitor who is not counted", () => {
  const silent = async () => {
    const relay = fakeRelay();
    const setItem = vi.spyOn(Storage.prototype, "setItem");
    lurk.init({ site: "wst_1" });
    lurk.page();
    lurk.track("click");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(relay.posts).toHaveLength(0);
    expect(listeners).toHaveLength(0);
    expect(setItem).not.toHaveBeenCalled();
  };

  it("sends Global Privacy Control: nothing is sent, stored or listened for", async () => {
    nav("globalPrivacyControl", true);
    await silent();
  });

  it("sends Do Not Track: the same", async () => {
    nav("doNotTrack", "1");
    await silent();
  });

  it("opted out on an earlier page load: the same", async () => {
    localStorage.setItem("lurk_optout", "1");
    await silent();
  });

  it("is counted with Do Not Track set to 0", async () => {
    nav("doNotTrack", "0");
    const relay = fakeRelay();
    lurk.init({ site: "wst_1" });
    await tick();
    expect(relay.posts).toHaveLength(1);
  });
});

describe("optout", () => {
  const hidePage = () => {
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
    document.dispatchEvent(new Event("visibilitychange", { bubbles: true }));
    Reflect.deleteProperty(document, "visibilityState");
  };
  const tenClicks = () => {
    for (let i = 0; i < 10; i++) lurk.track("click");
  };

  it("stops a batch that failed on the network: no retry after the opt-out", async () => {
    const relay = fakeRelay(answer("ready"), "network");
    lurk.init({ site: "wst_1" });
    await tick();
    tenClicks();
    await tick();
    expect(relay.posts).toHaveLength(2);
    lurk.optout();
    hidePage();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(relay.posts).toHaveLength(2);
    expect(relay.beacons).toHaveLength(0);
  });

  it("stops a batch answered deferred after the opt-out: nothing is put back or sent again", async () => {
    let release: (r: Response) => void = () => {};
    const held = new Promise<Response>((done) => {
      release = done;
    });
    const relay = fakeRelay(answer("ready"), held);
    lurk.init({ site: "wst_1" });
    await tick();
    tenClicks();
    await tick();
    lurk.optout();
    release(answer("deferred"));
    await vi.advanceTimersByTimeAsync(120_000);
    hidePage();
    expect(relay.posts).toHaveLength(2);
    expect(relay.beacons).toHaveLength(0);
  });

  it("sends no beacon when the page is hidden after the opt-out", async () => {
    const relay = fakeRelay();
    lurk.init({ site: "wst_1" });
    await tick();
    lurk.track("click");
    lurk.optout();
    hidePage();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(relay.posts).toHaveLength(1);
    expect(relay.beacons).toHaveLength(0);
  });

  it("drops waiting hits, sends nothing more, and is kept for later page loads", async () => {
    const relay = fakeRelay();
    lurk.init({ site: "wst_1" });
    await tick();
    lurk.track("click");
    lurk.optout();
    lurk.track("click");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(relay.posts).toHaveLength(1);
    expect(relay.beacons).toHaveLength(0);
    expect(localStorage.getItem("lurk_optout")).toBe("1");
  });

  it("optout(false) removes it", async () => {
    const relay = fakeRelay();
    lurk.init({ site: "wst_1" });
    await tick();
    lurk.optout();
    lurk.optout(false);
    expect(localStorage.getItem("lurk_optout")).toBeNull();
    lurk.track("click");
    await vi.advanceTimersByTimeAsync(10_000);
    expect(relay.bodies()[1]?.hits[0]?.name).toBe("click");
  });

  it("holds for the page load when storage is blocked", async () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new DOMException("blocked", "SecurityError");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("blocked", "SecurityError");
    });
    const relay = fakeRelay();
    lurk.init({ site: "wst_1" });
    await tick();
    lurk.optout();
    lurk.track("click");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(relay.posts).toHaveLength(1);
  });
});

describe("never throws", () => {
  it("before init, with bad input, or when the relay is unreachable", async () => {
    const relay = fakeRelay("network", answer("ready"));
    expect(() => {
      lurk.page();
      lurk.track("click");
      lurk.optout(false);
      lurk.init(null as never);
      lurk.init({ site: "wst_1", debug: true });
      lurk.track(undefined as never, 7 as never);
      lurk.page(42 as never);
    }).not.toThrow();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(relay.bodies()[0]?.hits[0]?.name).toBe("page_view");
  });

  it("drops a hit Lurk would refuse, and says why only with debug", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    fakeRelay();
    lurk.init({ site: "wst_1" });
    lurk.track("Bad Name");
    expect(warn).not.toHaveBeenCalled();
    vi.resetModules();
    ({ lurk } = await import("./index.ts"));
    lurk.init({ site: "wst_1", debug: true });
    lurk.track("Bad Name");
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/^\[lurk\] bad name Bad Name/));
  });
});
