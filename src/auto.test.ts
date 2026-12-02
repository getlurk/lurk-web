import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Lurk } from "./index.ts";
import { fakeRelay } from "./test-support/relay.ts";

/**
 * The automatic events through the real object. Failure modes: an event sent
 * when the brand did not ask (the site may not declare it); a click on an ordinary link counted; a query string or token leaving the
 * page in `file_path`; a click inside a link missed; an event sent for a visitor who is not counted.
 */

// A click on a link would navigate the test window: stop it first, as a page's own handler may.
window.addEventListener("click", (event) => event.preventDefault(), true);

let lurk: Lurk;
const listeners: [string, EventListenerOrEventListenerObject][] = [];
const tick = () => vi.advanceTimersByTimeAsync(0);

function click(href: string | null, inner = false) {
  const link = document.createElement("a");
  if (href !== null) link.setAttribute("href", href);
  const target = inner ? link.appendChild(document.createElement("span")) : link;
  document.body.append(link);
  target.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  link.remove();
}

async function start(config: Partial<Parameters<Lurk["init"]>[0]> = {}) {
  vi.resetModules();
  ({ lurk } = await import("./index.ts"));
  lurk.init({ site: "wst_1", pageViews: "manual", ...config });
  await tick();
}

const sent = (relay: ReturnType<typeof fakeRelay>) => relay.bodies().flatMap((b) => b.hits);

beforeEach(() => {
  vi.useFakeTimers({ now: new Date("2026-11-14T10:00:00.000Z") });
  Object.defineProperty(navigator, "webdriver", { configurable: true, value: false });
  localStorage.clear();
  history.replaceState(null, "", "/pricing");
  const add = document.addEventListener.bind(document);
  vi.spyOn(document, "addEventListener").mockImplementation((type, listener, options) => {
    if (listener) listeners.push([type, listener]);
    add(type, listener, options);
  });
});

afterEach(() => {
  for (const [type, listener] of listeners.splice(0))
    document.removeEventListener(type, listener, true);
  for (const key of ["webdriver", "globalPrivacyControl", "doNotTrack"])
    Reflect.deleteProperty(navigator, key);
  vi.useRealTimers();
});

describe("off by default", () => {
  it("sends nothing and listens for nothing when neither is asked for", async () => {
    const relay = fakeRelay();
    await start();
    expect(listeners).toHaveLength(0);
    click("https://other.example/x");
    click("/files/a.pdf");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(relay.posts).toHaveLength(0);
  });

  it("with only outboundLinks, a file link counts as nothing", async () => {
    const relay = fakeRelay();
    await start({ outboundLinks: true });
    click("/files/a.pdf");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(relay.posts).toHaveLength(0);
  });

  it("with only fileDownloads, a link to another host counts as nothing", async () => {
    const relay = fakeRelay();
    await start({ fileDownloads: true });
    click("https://other.example/x");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(relay.posts).toHaveLength(0);
  });
});

describe("outbound_link", () => {
  it("is sent for a link to another host, with the host only, from the page's own path", async () => {
    const relay = fakeRelay();
    await start({ outboundLinks: true });
    click("https://partner.example:8443/deal?token=secret#x");
    await tick();
    expect(sent(relay)).toEqual([
      expect.objectContaining({
        name: "outbound_link",
        path: "/pricing",
        properties: { host: "partner.example" },
      }),
    ]);
    expect(JSON.stringify(relay.bodies())).not.toMatch(/token|secret|deal/);
  });

  it("is sent for a click on something inside the link", async () => {
    const relay = fakeRelay();
    await start({ outboundLinks: true });
    click("https://partner.example/", true);
    await tick();
    expect(sent(relay).map((h) => h.name)).toEqual(["outbound_link"]);
  });

  it("is not sent for this host, a relative link, mailto, tel, javascript, a fragment or a link without an address", async () => {
    const relay = fakeRelay();
    await start({ outboundLinks: true });
    for (const href of [
      "https://shop.example/x",
      "/x",
      "x",
      "#top",
      "mailto:a@b.c",
      "tel:+1",
      "javascript:void(0)",
      null,
    ])
      click(href);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(relay.posts).toHaveLength(0);
  });

  it("cuts the host to maxValueLength like any property", async () => {
    const relay = fakeRelay();
    await start({ outboundLinks: true, maxValueLength: 5 });
    click("https://partner.example/");
    await tick();
    expect(sent(relay)[0]?.properties).toEqual({ host: "partn" });
  });
});

describe("file_download", () => {
  it("is sent for a known extension, with the path only and the extension in lower case", async () => {
    const relay = fakeRelay();
    await start({ fileDownloads: true });
    click("/files/Report.PDF?token=secret#p2");
    await tick();
    expect(sent(relay)).toEqual([
      expect.objectContaining({
        name: "file_download",
        path: "/pricing",
        properties: { file_path: "/files/Report.PDF", file_ext: "pdf" },
      }),
    ]);
    expect(JSON.stringify(relay.bodies())).not.toMatch(/token|secret|p2/);
  });

  it.each(["pdf", "zip", "csv", "xlsx", "docx", "pptx", "dmg", "exe", "mp3", "mp4"])(
    "knows .%s",
    async (ext) => {
      const relay = fakeRelay();
      await start({ fileDownloads: true });
      click(`/f/a.${ext}`);
      await tick();
      expect(sent(relay)[0]?.properties?.file_ext).toBe(ext);
    },
  );

  it("is not sent for a page, an image, a path that only mentions the extension, or a bare extension segment", async () => {
    const relay = fakeRelay();
    await start({ fileDownloads: true });
    for (const href of ["/a.html", "/a", "/a.pdf/view", "/pdf", "/a.pdfx", "/a.png", "/"])
      click(href);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(relay.posts).toHaveLength(0);
  });

  it("and a file on another host, with both events asked for, counts as both", async () => {
    const relay = fakeRelay();
    await start({ outboundLinks: true, fileDownloads: true });
    click("https://cdn.example/a.zip");
    await vi.advanceTimersByTimeAsync(5_000);
    expect(sent(relay).map((h) => h.name)).toEqual(["outbound_link", "file_download"]);
  });
});

describe("a visitor who is not counted", () => {
  it("has no listener and sends nothing with Global Privacy Control", async () => {
    Object.defineProperty(navigator, "globalPrivacyControl", { configurable: true, value: true });
    const relay = fakeRelay();
    await start({ outboundLinks: true, fileDownloads: true });
    expect(listeners).toHaveLength(0);
    click("https://other.example/");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(relay.posts).toHaveLength(0);
  });

  it("sends nothing after an opt-out", async () => {
    const relay = fakeRelay();
    await start({ outboundLinks: true, fileDownloads: true });
    lurk.optout();
    click("https://other.example/");
    click("/a.pdf");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(relay.posts).toHaveLength(0);
  });
});
