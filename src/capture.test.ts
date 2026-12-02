import { describe, expect, it, vi } from "vitest";
import { cut, makeHit } from "./capture.ts";
import type { WireHit } from "./wire.ts";

/** The path a page view of `raw` is sent with, or undefined when the hit is dropped. */
const cleanPath = (raw: string): string | undefined => {
  const hit = makeHit("page_view", raw, undefined, 255);
  return typeof hit === "string" ? undefined : hit.path;
};

/**
 * The hit rules. Lurk refuses a whole hit for one bad field, so the failure
 * modes are: a hit sent that Lurk refuses (a bad name, too many properties, a number that is not finite, a path Lurk refuses);
 * a hit dropped that Lurk would keep; a long value sent whole (refused) or cut into text that is not well formed (refused).
 */

const ok = (hit: WireHit | string): WireHit => {
  if (typeof hit === "string") throw new Error(hit);
  return hit;
};

describe("hit names", () => {
  it.each([
    ["page_view", true],
    ["a", true],
    ["signup_2", true],
    ["a".repeat(64), true],
    ["a".repeat(65), false],
    ["Signup", false],
    ["2fa", false],
    ["_x", false],
    ["sign-up", false],
    ["", false],
    [undefined, false],
  ])("%s is %s", (name, kept) => {
    expect(typeof makeHit(name, "/", undefined, 255) !== "string").toBe(kept);
  });
});

describe("paths", () => {
  it.each([
    ["/", "/"],
    ["/pricing", "/pricing"],
    ["/a/b?ref=x#top", "/a/b"],
    ["/a%20b", "/a%20b"],
    ["//evil.example/x", undefined],
    ["/a\\b", undefined],
    ["/a b", undefined],
    ["/a\u0007", undefined],
    ["pricing", undefined],
    ["", undefined],
  ])("%j becomes %j", (raw, path) => {
    expect(cleanPath(raw)).toBe(path);
  });

  it("are cut at 2,048 characters", () => {
    expect(cleanPath(`/${"a".repeat(3_000)}`)).toHaveLength(2_048);
  });

  it("drop the hit when Lurk would refuse them, and the reason never shows the query", () => {
    expect(makeHit("page_view", "//x?token=secret#f", undefined, 255)).toBe("bad path //x");
    expect(cleanPath("/a\uD800b")).toBeUndefined();
  });
});

describe("properties", () => {
  it("keep strings, finite numbers and booleans", () => {
    const hit = ok(makeHit("signup", "/", { plan: "pro", seats: 3, trial: false }, 255));
    expect(hit.properties).toEqual({ plan: "pro", seats: 3, trial: false });
  });

  it("cut a long string to the value length and keep the hit", () => {
    const hit = ok(makeHit("signup", "/", { note: "x".repeat(300) }, 255));
    expect(hit.properties?.note).toHaveLength(255);
  });

  it("never cut a surrogate pair in half", () => {
    expect(cut(`${"x".repeat(9)}😀`, 10)).toBe("x".repeat(9));
    expect(cut("x".repeat(9) + "😀", 11)).toBe(`${"x".repeat(9)}😀`);
  });

  it.each([
    ["more than 20", Object.fromEntries(Array.from({ length: 21 }, (_, i) => [`p${i}`, 1]))],
    ["NaN", { n: Number.NaN }],
    ["Infinity", { n: Number.POSITIVE_INFINITY }],
    ["an object value", { n: { deep: 1 } }],
    ["a bad name", { "Bad-Name": 1 }],
    ["not an object", "plan=pro"],
  ])("drop the hit for %s", (_, properties) => {
    expect(typeof makeHit("signup", "/", properties, 255)).toBe("string");
  });

  it.each([
    ["a control character", "a\nb"],
    ["a lone high surrogate", "a\uD800b"],
    ["a lone low surrogate", "\uDC00"],
  ])("leave out a value with %s, and keep the hit and the other properties", (_, bad) => {
    const say = vi.fn();
    const hit = ok(makeHit("signup", "/", { note: bad, plan: "pro" }, 255, say));
    expect(hit.properties).toEqual({ plan: "pro" });
    expect(say).toHaveBeenCalledWith(expect.stringMatching(/^left out note: /));
  });

  it("keep a value with a whole surrogate pair", () => {
    expect(ok(makeHit("signup", "/", { mood: "😀" }, 255)).properties).toEqual({ mood: "😀" });
  });

  it("allow exactly 20", () => {
    const twenty = Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`p${i}`, i]));
    expect(ok(makeHit("signup", "/", twenty, 255)).properties).toEqual(twenty);
  });

  it("are left out when empty", () => {
    expect(ok(makeHit("signup", "/", {}, 255))).not.toHaveProperty("properties");
  });
});

it("a hit has a fresh UUID and the time in UTC with milliseconds", () => {
  const a = ok(makeHit("page_view", "/", undefined, 255));
  const b = ok(makeHit("page_view", "/", undefined, 255));
  expect(a.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  expect(a.id).not.toBe(b.id);
  expect(a.occurred_at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
});

it("a page without crypto.randomUUID (not a secure context) still gets version 4 UUIDs", () => {
  Object.defineProperty(crypto, "randomUUID", { configurable: true, value: undefined });
  try {
    const hit = ok(makeHit("page_view", "/", undefined, 255));
    expect(hit.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  } finally {
    Reflect.deleteProperty(crypto, "randomUUID");
  }
});
