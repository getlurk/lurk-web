import { afterEach, beforeEach, expect, it, vi } from "vitest";

/**
 * The second script file (`src/auto-tag.ts`): it reads the two flags the main file put
 * on its tag and sends through `window.lurk`. Failure modes: it watches an event it was not asked for, or does nothing without
 * `window.lurk`, or throws on a page where the main file did not load.
 */
const listeners: [string, EventListenerOrEventListenerObject][] = [];

function load(attributes: Record<string, string>) {
  const script = document.createElement("script");
  for (const [name, value] of Object.entries(attributes)) script.setAttribute(name, value);
  Object.defineProperty(document, "currentScript", { configurable: true, value: script });
  vi.resetModules();
  return import("./auto-tag.ts");
}

const click = (href: string) => {
  const link = document.createElement("a");
  link.setAttribute("href", href);
  document.body.append(link);
  link.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  link.remove();
};

beforeEach(() => {
  window.addEventListener("click", (event) => event.preventDefault(), {
    capture: true,
    once: true,
  });
  const add = document.addEventListener.bind(document);
  vi.spyOn(document, "addEventListener").mockImplementation((type, listener, options) => {
    if (listener) listeners.push([type, listener]);
    add(type, listener, options);
  });
});
afterEach(() => {
  for (const [type, listener] of listeners.splice(0))
    document.removeEventListener(type, listener, true);
  Reflect.deleteProperty(document, "currentScript");
  Reflect.deleteProperty(window, "lurk");
});

it("watches the events its flags name and sends them through window.lurk.track", async () => {
  const track = vi.fn();
  Object.defineProperty(window, "lurk", { configurable: true, value: { track } });
  await load({ "data-outbound-links": "true", "data-file-downloads": "false" });
  click("https://other.example/x");
  click("/a.pdf");
  expect(track.mock.calls).toEqual([["outbound_link", { host: "other.example" }]]);
});

it("does nothing, and does not throw, without window.lurk or without its own tag", async () => {
  await expect(load({ "data-outbound-links": "true" })).resolves.toBeDefined();
  expect(listeners).toHaveLength(0);
  Object.defineProperty(window, "lurk", { configurable: true, value: { track: vi.fn() } });
  Reflect.deleteProperty(document, "currentScript");
  vi.resetModules();
  await expect(import("./auto-tag.ts")).resolves.toBeDefined();
  expect(listeners).toHaveLength(0);
});
