import { afterEach, expect, it, vi } from "vitest";

// The real enforcement is covered in Chromium; this verifies the policy cannot approve a different URL.
afterEach(() => {
  Reflect.deleteProperty(window, "trustedTypes");
  Reflect.deleteProperty(document, "currentScript");
  Reflect.deleteProperty(navigator, "webdriver");
});
it("allows only the computed sibling auto.js URL", async () => {
  let factory: ((value: string) => string) | undefined;
  Object.defineProperty(window, "trustedTypes", {
    configurable: true,
    value: {
      createPolicy(name: string, rules: { createScriptURL: (value: string) => string }) {
        expect(name).toBe("lurk-web");
        factory = rules.createScriptURL;
        return rules;
      },
    },
  });
  const script = document.createElement("script");
  script.src = "https://shop.example/static/lurk.js";
  script.dataset.site = "wst_test";
  script.dataset.outboundLinks = "true";
  script.dataset.pageViews = "manual";
  Object.defineProperty(document, "currentScript", { configurable: true, value: script });
  Object.defineProperty(navigator, "webdriver", { configurable: true, value: false });
  vi.spyOn(document.head, "append").mockImplementation(() => undefined);
  vi.resetModules();
  await import("./tag.ts");
  expect(factory?.("https://shop.example/static/auto.js")).toBe(
    "https://shop.example/static/auto.js",
  );
  expect(() => factory?.("https://elsewhere.example/code.js")).toThrow("Unexpected script URL");
});
