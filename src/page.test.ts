import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Lurk } from "./index.ts";
import { clearVisitorId } from "./privacy.ts";
import { answer, fakeRelay } from "./test-support/relay.ts";

/**
 * What a page view carries and when one is sent on its own. Failure
 * modes: a query string, fragment or title leaving the page; a landing value sent twice, or on a hit it does not belong to; a value
 * Lurk refuses (so the whole hit is lost) sent anyway; a route change not counted, or one that only changed the query counted; a
 * browser history method broken or left wrapped when nothing is counted; `consent` or `reset` doing more than they say.
 */

const BASE = "https://shop.example";
let lurk: Lurk;
const listeners: [string, EventListenerOrEventListenerObject][] = [];
const { pushState, replaceState } = history;
const tick = () => vi.advanceTimersByTimeAsync(0);
const at = (url: string) => history.replaceState(null, "", url);
const referrer = (value: string) =>
  Object.defineProperty(document, "referrer", { configurable: true, value });

async function start(config: Parameters<Lurk["init"]>[0] = { site: "wst_1" }) {
  vi.resetModules();
  ({ lurk } = await import("./index.ts"));
  lurk.init(config);
  await tick();
}

beforeEach(() => {
  vi.useFakeTimers({ now: new Date("2026-11-14T10:00:00.000Z") });
  Object.defineProperty(navigator, "webdriver", { configurable: true, value: false });
  localStorage.clear();
  const add = window.addEventListener.bind(window);
  vi.spyOn(window, "addEventListener").mockImplementation((type, listener, options) => {
    if (listener) listeners.push([type, listener]);
    add(type, listener, options);
  });
  history.pushState = pushState;
  history.replaceState = replaceState;
  at("/pricing");
  referrer("");
});

afterEach(() => {
  for (const [type, listener] of listeners.splice(0)) window.removeEventListener(type, listener);
  history.pushState = pushState;
  history.replaceState = replaceState;
  Reflect.deleteProperty(document, "referrer");
  for (const key of ["webdriver", "globalPrivacyControl", "doNotTrack"])
    Reflect.deleteProperty(navigator, key);
  vi.useRealTimers();
});

describe("the landing URL and the referrer", () => {
  it("go on the first page view only: utm values, click ids and the referrer's origin, never the query", async () => {
    const relay = fakeRelay();
    at(
      "/pricing?utm_source=news&utm_medium=email&utm_campaign=Spring&gclid=g1&fbclid=f1&plan=pro&email=a%40b.c#top",
    );
    referrer("https://news.example/read/1?id=7");
    await start();
    const [first] = relay.bodies();
    expect(first?.hits[0]).toMatchObject({
      name: "page_view",
      path: "/pricing",
      referrer: "https://news.example",
      utm_source: "news",
      utm_medium: "email",
      utm_campaign: "Spring",
      click_ids: [
        { kind: "gclid", value: "g1" },
        { kind: "fbclid", value: "f1" },
      ],
    });
    expect(JSON.stringify(first)).not.toMatch(/plan=pro|a%40b|a@b|id=7|#top|read\/1/);
    lurk.page("/docs");
    await vi.advanceTimersByTimeAsync(5_000);
    const second = relay.bodies()[1]?.hits[0];
    expect(second).toMatchObject({ name: "page_view", path: "/docs" });
    for (const key of ["referrer", "utm_source", "utm_medium", "utm_campaign", "click_ids"])
      expect(second).not.toHaveProperty(key);
  });

  it("know the nine click id kinds and no others, and a kind only once", async () => {
    const relay = fakeRelay();
    const kinds = [
      "gclid",
      "dclid",
      "gbraid",
      "wbraid",
      "msclkid",
      "fbclid",
      "ttclid",
      "li_fat_id",
      "twclid",
    ];
    at(`/pricing?${kinds.map((k) => `${k}=${k}-v`).join("&")}&yclid=y&gclid=second&_ga=1`);
    await start();
    expect(relay.bodies()[0]?.hits[0]?.click_ids).toEqual(
      kinds.map((kind) => ({ kind, value: `${kind}-v` })),
    );
  });

  it("send no empty field: no utm value, no click id, no referrer, no property", async () => {
    const relay = fakeRelay();
    at("/pricing?utm_source=&gclid=&x=1");
    await start();
    expect(Object.keys(relay.bodies()[0]?.hits[0] ?? {}).sort()).toEqual([
      "id",
      "name",
      "occurred_at",
      "path",
    ]);
  });

  it("leave out a value Lurk would refuse and keep the hit and the rest: nothing is cut", async () => {
    const relay = fakeRelay();
    const long = "x".repeat(256);
    const clickLong = "y".repeat(1_025);
    at(
      `/pricing?utm_source=${long}&utm_medium=%07bell&utm_campaign=ok&gclid=${clickLong}&fbclid=%00x&dclid=${"z".repeat(1_024)}`,
    );
    await start();
    const sent = relay.bodies()[0]?.hits[0];
    expect(sent?.utm_campaign).toBe("ok");
    expect(sent).not.toHaveProperty("utm_source");
    expect(sent).not.toHaveProperty("utm_medium");
    expect(sent?.click_ids).toEqual([{ kind: "dclid", value: "z".repeat(1_024) }]);
  });

  it("leave the referrer out when it is this origin, not a web address, or empty", async () => {
    for (const value of [`${BASE}/other`, "android-app://com.example", "", "javascript:alert(1)"]) {
      const relay = fakeRelay();
      referrer(value);
      await start();
      expect(relay.bodies()[0]?.hits[0]).not.toHaveProperty("referrer");
      relay.posts.length = 0;
    }
  });

  it("keep a referrer with a port, and cut its path", async () => {
    const relay = fakeRelay();
    referrer("http://news.example:8080/a/b?c=d#e");
    await start();
    expect(relay.bodies()[0]?.hits[0]?.referrer).toBe("http://news.example:8080");
  });

  it("are read at init: a manual first page view later still carries them, once, and a custom event never does", async () => {
    const relay = fakeRelay();
    at("/pricing?utm_source=news&gclid=g1");
    referrer("https://news.example/");
    await start({ site: "wst_1", pageViews: "manual" });
    at("/elsewhere");
    lurk.track("signup");
    await tick();
    lurk.page();
    await vi.advanceTimersByTimeAsync(5_000);
    const hits = relay.bodies().flatMap((b) => b.hits);
    expect(hits.map((h) => h.name)).toEqual(["signup", "page_view"]);
    expect(hits[0]).not.toHaveProperty("utm_source");
    expect(hits[1]).toMatchObject({
      path: "/elsewhere",
      utm_source: "news",
      referrer: "https://news.example",
    });
  });
});

describe("a route change", () => {
  it("sends a page view of the new path after pushState, replaceState and popstate", async () => {
    const relay = fakeRelay();
    await start();
    history.pushState({}, "", "/docs");
    history.replaceState({}, "", "/docs/start");
    history.pushState({}, "", "/");
    window.dispatchEvent(new PopStateEvent("popstate"));
    await vi.advanceTimersByTimeAsync(5_000);
    expect(relay.bodies().flatMap((b) => b.hits.map((h) => h.path))).toEqual([
      "/pricing",
      "/docs",
      "/docs/start",
      "/",
    ]);
  });

  it("follows the back button", async () => {
    const relay = fakeRelay();
    await start();
    history.pushState({}, "", "/docs");
    await tick();
    at("/pricing");
    window.dispatchEvent(new PopStateEvent("popstate"));
    await vi.advanceTimersByTimeAsync(5_000);
    expect(relay.bodies().flatMap((b) => b.hits.map((h) => h.path))).toEqual([
      "/pricing",
      "/docs",
      "/pricing",
    ]);
  });

  it("sends nothing when only the query or the hash changed, or the path did not", async () => {
    const relay = fakeRelay();
    await start();
    history.pushState({}, "", "/pricing?plan=pro");
    history.replaceState({}, "", "/pricing#faq");
    history.pushState({}, "", "/pricing");
    window.dispatchEvent(new PopStateEvent("popstate"));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(relay.posts).toHaveLength(1);
  });

  it("keeps what the history methods do: the state, the URL, the return value, and an error the page would get", async () => {
    fakeRelay();
    await start();
    expect(history.pushState({ a: 1 }, "", "/docs")).toBeUndefined();
    expect(history.state).toEqual({ a: 1 });
    expect(location.pathname).toBe("/docs");
    expect(() => history.pushState({}, "", "https://other.example/x")).toThrow();
  });

  it("is not counted with manual page views: the history is left as it was", async () => {
    const relay = fakeRelay();
    await start({ site: "wst_1", pageViews: "manual" });
    expect(history.pushState).toBe(pushState);
    expect(history.replaceState).toBe(replaceState);
    history.pushState({}, "", "/docs");
    window.dispatchEvent(new PopStateEvent("popstate"));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(relay.posts).toHaveLength(0);
  });

  it("is not counted for a visitor who is not counted: the history is left as it was", async () => {
    Object.defineProperty(navigator, "globalPrivacyControl", { configurable: true, value: true });
    const relay = fakeRelay();
    await start();
    expect(history.pushState).toBe(pushState);
    history.pushState({}, "", "/docs");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(relay.posts).toHaveLength(0);
  });

  it("is not counted after the visitor opted out", async () => {
    const relay = fakeRelay();
    await start();
    lurk.optout();
    history.pushState({}, "", "/docs");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(relay.posts).toHaveLength(1);
  });

  it("carries no landing values: they belong to the first page view", async () => {
    const relay = fakeRelay();
    at("/pricing?utm_source=news");
    await start();
    history.pushState({}, "", "/docs");
    await vi.advanceTimersByTimeAsync(5_000);
    expect(relay.bodies()[1]?.hits[0]).not.toHaveProperty("utm_source");
  });
});

/**
 * What the script writes to delete the relay's cookie on `shop.example`: host-only, then with the page's host as `Domain` (the relay
 * may name a parent domain, slice 5b). Never `domain=example`: a browser takes no cookie for a top-level domain. happy-dom ignores
 * `max-age=0`, so the tests read the writes, not the jar; the browser spec (`e2e/identified.spec.ts`) proves the deletes.
 */
const DELETE = ["lurk_vid=;max-age=0;path=/", "lurk_vid=;max-age=0;path=/;domain=shop.example"];
let writes: string[] = [];
const watchCookie = () => {
  writes = [];
  vi.spyOn(document, "cookie", "set").mockImplementation((value) => {
    writes.push(value);
  });
};

describe("consent", () => {
  it("drops waiting anonymous hits when consent is granted", async () => {
    const relay = fakeRelay();
    await start();
    lurk.page("/before-consent");
    lurk.consent(true);
    lurk.page("/after-consent");
    await vi.advanceTimersByTimeAsync(10_000);
    const [anonymous, consented] = relay.bodies();
    expect(anonymous?.consent).toBeUndefined();
    expect(consented).toMatchObject({
      consent: true,
      hits: [{ path: "/after-consent", starts_new_context: true }],
    });
    expect(consented?.ref_hit_id).toBeUndefined();
    expect(relay.bodies().flatMap((body) => body.hits.map((hit) => hit.path))).toEqual([
      "/pricing",
      "/after-consent",
    ]);
  });

  it("does not put back an anonymous batch deferred after consent is granted", async () => {
    const pending = Promise.withResolvers<Response>();
    const relay = fakeRelay(answer("ready"), pending.promise);
    await start();
    lurk.page("/before-consent");
    await vi.advanceTimersByTimeAsync(5_000);
    expect(relay.bodies()[1]).toMatchObject({ hits: [{ path: "/before-consent" }] });
    lurk.consent(true);
    lurk.page("/after-consent");
    pending.resolve(answer("deferred"));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(relay.bodies().map((body) => [body.consent, body.hits.map((hit) => hit.path)])).toEqual([
      [undefined, ["/pricing"]],
      [undefined, ["/before-consent"]],
      [true, ["/after-consent"]],
    ]);
  });

  it("a page that never calls it sends the same bytes as before: no consent field, no request of its own, no cookie touched, nothing stored", async () => {
    const relay = fakeRelay();
    const setItem = vi.spyOn(Storage.prototype, "setItem");
    watchCookie();
    await start();
    lurk.track("click", { a: 1 });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(relay.posts.length).toBeGreaterThan(0);
    for (const post of relay.posts) {
      expect(post.init.body).toBe(JSON.stringify(post.body));
      expect(Object.keys(post.body)).not.toContain("consent");
      expect(post.init).not.toHaveProperty("credentials", "omit");
    }
    // The first body, byte for byte: the keys and their order are the ones the script always sent.
    expect(Object.keys(relay.bodies()[0] ?? {})).toEqual(["site_id", "visitor", "hits"]);
    expect(writes).toEqual([]);
    expect(setItem).not.toHaveBeenCalled();
  });

  it("consent(true) puts consent: true on every later body and does not touch the cookie", async () => {
    const relay = fakeRelay();
    watchCookie();
    await start();
    lurk.consent(true);
    lurk.page("/a");
    lurk.page("/b");
    await vi.advanceTimersByTimeAsync(10_000);
    const later = relay
      .bodies()
      .filter((b) => b.hits.some((h) => h.path === "/a" || h.path === "/b"));
    expect(later.length).toBeGreaterThan(0);
    expect(later.every((b) => b.consent === true)).toBe(true);
    expect(writes).toEqual([]);
  });

  it("a changed answer starts a new visit, in both directions, and the same answer again does not", async () => {
    const relay = fakeRelay();
    await start();
    lurk.consent(false);
    lurk.page("/same");
    await vi.advanceTimersByTimeAsync(5_000);
    lurk.consent(true);
    lurk.page("/after-true");
    await vi.advanceTimersByTimeAsync(5_000);
    lurk.consent(true);
    lurk.page("/again");
    await vi.advanceTimersByTimeAsync(5_000);
    lurk.consent(false);
    lurk.page("/after-false");
    await vi.advanceTimersByTimeAsync(10_000);
    const flagged = relay
      .bodies()
      .flatMap((b) => b.hits)
      .filter((h) => h.starts_new_context)
      .map((h) => h.path);
    expect(flagged).toEqual(["/after-true", "/after-false"]);
    const body = (path: string) => relay.bodies().find((b) => b.hits[0]?.path === path);
    expect(body("/after-true")?.ref_hit_id).toBeUndefined();
    expect(body("/after-true")?.consent).toBe(true);
    expect(body("/after-false")?.ref_hit_id).toBeUndefined();
    expect(body("/after-false")).not.toHaveProperty("consent");
  });

  it("an answer given before init counts from the first body", async () => {
    const relay = fakeRelay();
    vi.resetModules();
    ({ lurk } = await import("./index.ts"));
    lurk.consent(true);
    lurk.init({ site: "wst_1" });
    await tick();
    expect(relay.bodies()[0]?.consent).toBe(true);
  });

  it("only the value true is consent", async () => {
    const relay = fakeRelay();
    await start();
    for (const value of ["yes", 1, undefined, null] as never[]) lurk.consent(value);
    lurk.page("/x");
    await vi.advanceTimersByTimeAsync(10_000);
    expect(relay.bodies().every((b) => !("consent" in b))).toBe(true);
  });

  it("never throws, before init or with a blocked cookie jar, and prints nothing even with debug", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    fakeRelay();
    lurk = (await import("./index.ts")).lurk;
    expect(() => lurk.consent(true)).not.toThrow();
    await start({ site: "wst_1", debug: true });
    lurk.consent(true);
    lurk.consent(false);
    expect(warn).not.toHaveBeenCalled();
    vi.spyOn(document, "cookie", "set").mockImplementation(() => {
      throw new Error("sandboxed");
    });
    expect(() => lurk.consent(false)).not.toThrow();
    expect(() => lurk.reset()).not.toThrow();
    expect(() => lurk.optout()).not.toThrow();
  });
});

describe("the visitor id cookie is deleted by", () => {
  it("consent(false), even when this page never consented", async () => {
    fakeRelay();
    await start();
    watchCookie();
    lurk.consent(false);
    expect(writes).toEqual(DELETE);
  });

  it("reset()", async () => {
    fakeRelay();
    await start();
    watchCookie();
    lurk.reset();
    expect(writes).toEqual(DELETE);
  });

  it("optout(), and optout(false) does not touch it", async () => {
    fakeRelay();
    await start();
    watchCookie();
    lurk.optout(false);
    expect(writes).toEqual([]);
    lurk.optout();
    expect(writes).toEqual(DELETE);
  });

  it.each([
    [
      "Global Privacy Control",
      () =>
        Object.defineProperty(navigator, "globalPrivacyControl", {
          configurable: true,
          value: true,
        }),
    ],
    [
      "Do Not Track",
      () => Object.defineProperty(navigator, "doNotTrack", { configurable: true, value: "1" }),
    ],
    ["a stored opt-out", () => localStorage.setItem("lurk_optout", "1")],
  ])("%s, at init, with no request", async (_, signal) => {
    const relay = fakeRelay();
    watchCookie();
    signal();
    await start();
    expect(writes).toEqual(DELETE);
    lurk.consent(true);
    lurk.page("/x");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(relay.posts).toHaveLength(0);
    // Consent after the signal does not bring it back: nothing more is written.
    expect(writes).toEqual(DELETE);
  });

  it.each([
    ["www.shop.example", ["", ";domain=www.shop.example", ";domain=shop.example"]],
    [
      "a.b.shop.co.uk",
      ["", ";domain=a.b.shop.co.uk", ";domain=b.shop.co.uk", ";domain=shop.co.uk", ";domain=co.uk"],
    ],
    ["localhost", [""]],
  ])(
    "each scope a relay can set on %s: host-only, then the host and every parent but the last label",
    (host, scopes) => {
      watchCookie();
      vi.stubGlobal("location", { hostname: host });
      clearVisitorId();
      expect(writes).toEqual(scopes.map((scope) => `lurk_vid=;max-age=0;path=/${scope}`));
    },
  );

  it("and consent(true) never deletes it", async () => {
    fakeRelay();
    await start();
    watchCookie();
    lurk.consent(true);
    expect(writes).toEqual([]);
  });
});

describe("reset", () => {
  it("makes the next body start a new visit with its first hit saying so, and the later ones continue that visit", async () => {
    const relay = fakeRelay();
    await start();
    lurk.page("/a");
    lurk.reset();
    lurk.page("/b");
    lurk.page("/c");
    await vi.advanceTimersByTimeAsync(10_000);
    const bodies = relay.bodies();
    const [opening] = bodies;
    // `/a` was waiting when the visit was reset, so it opens the new visit.
    const after = bodies.find((b) => b.hits.some((h) => h.path === "/a"));
    expect(opening?.hits[0]).not.toHaveProperty("starts_new_context");
    expect(after?.ref_hit_id).toBeUndefined();
    expect(after?.hits[0]).toMatchObject({ path: "/a", starts_new_context: true });
    const all = bodies.flatMap((b) => b.hits);
    expect(all.filter((h) => h.starts_new_context)).toHaveLength(1);
    expect(all.map((h) => h.path)).toEqual(["/pricing", "/a", "/b", "/c"]);
  });

  it("never throws, before init or after an opt-out, and stores nothing", async () => {
    const setItem = vi.spyOn(Storage.prototype, "setItem");
    const relay = fakeRelay();
    lurk = (await import("./index.ts")).lurk;
    expect(() => lurk.reset()).not.toThrow();
    await start();
    lurk.optout();
    setItem.mockClear();
    expect(() => lurk.reset()).not.toThrow();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(setItem).not.toHaveBeenCalled();
    expect(relay.posts).toHaveLength(1);
  });
});
