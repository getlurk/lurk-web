// @vitest-environment node
import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { relayIdentifyRetrySeconds, relayTimeoutMs } from "../limits.ts";
import { type IdentifyConfig, type IdentifyInput, identify } from "./index.ts";

// Synthetic values only; the fixture key deliberately has no credential prefix.
const KEY = ["identify", "test", "credential"].join("-");
const VISITOR = ["01234567", "89ab", "4cde", "8fab", "0123456789ab"].join("-");
const config: IdentifyConfig = { projectKey: KEY, apiUrl: "https://api.example/base/" };
const input: IdentifyInput = {
  siteId: "wst_test_site",
  user: "signed-in-test-user",
  cookieHeader: `session=not-forwarded; lurk_vid=${VISITOR}; unrelated=private`,
};
const success = (linked = "new", shared = false) => Response.json({ linked, shared });
const refusal = (status: number, code: string) =>
  Response.json(
    {
      error: { code, message: `${KEY} ${VISITOR}`, param: VISITOR, request_id: KEY },
    },
    { status },
  );
const retryMs = relayIdentifyRetrySeconds * 1_000;

const fetch = vi.fn<typeof globalThis.fetch>();
let logs: ReturnType<typeof vi.spyOn>[];

beforeEach(() => {
  vi.useFakeTimers();
  fetch.mockReset().mockImplementation(async () => success());
  vi.stubGlobal("fetch", fetch);
  logs = (["log", "info", "warn", "error", "debug"] as const).map((method) =>
    vi.spyOn(console, method).mockImplementation(() => {}),
  );
});
afterEach(() => {
  for (const log of logs) expect(log).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
  vi.useRealTimers();
});

function request(at = 0): { headers: Headers; body: Record<string, string>; init: RequestInit } {
  const init = fetch.mock.calls[at]?.[1];
  expect(init).toBeDefined();
  return {
    headers: new Headers(init?.headers),
    body: JSON.parse(String(init?.body)),
    init: init ?? {},
  };
}

async function finishRetry<T>(pending: Promise<T>): Promise<T> {
  await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
  await vi.advanceTimersByTimeAsync(retryMs);
  return pending;
}

describe("server-side identify", () => {
  it.each([
    null,
    "",
    "other=cookie",
    "lurk_vid=edited",
    `lurk_vid=${VISITOR.slice(0, -1)}`,
    `lurk_vid=${VISITOR.toUpperCase()}`,
    `lurk_vid=${encodeURIComponent(`"${VISITOR}"`)}`,
  ])(
    "skips a missing or malformed cookie (%s), without making an id or calling Lurk",
    async (cookieHeader) => {
      const random = vi.spyOn(crypto, "randomUUID");
      expect(await identify(config, { ...input, cookieHeader })).toEqual({
        status: "skipped",
        reason: "no_visitor",
      });
      expect(fetch).not.toHaveBeenCalled();
      expect(random).not.toHaveBeenCalled();
    },
  );

  it("uses the visitor cookie, and never forwards other cookies or upstream fields", async () => {
    fetch.mockResolvedValueOnce(
      Response.json({ linked: "new", shared: false, key: KEY, visitor: VISITOR }),
    );
    const result = await identify(config, {
      ...input,
      cookieHeader: input.cookieHeader,
    });
    expect(result).toEqual({ status: "identified", linked: "new", shared: false });
    expect(fetch.mock.calls[0]?.[0]).toBe("https://api.example/base/v1/web/identify");
    const sent = request();
    expect(sent.init.method).toBe("POST");
    expect(sent.init.redirect).toBe("manual");
    expect(sent.headers.get("authorization")).toBe(`Bearer ${KEY}`);
    expect(sent.headers.get("content-type")).toBe("application/json");
    expect(sent.headers.get("cookie")).toBeNull();
    expect(sent.body).toEqual({ site_id: input.siteId, visitor_id: VISITOR, user: input.user });
    expect(JSON.stringify(result)).not.toContain(KEY);
    expect(JSON.stringify(result)).not.toContain(VISITOR);
  });

  it("preserves already and shared without naming any other person", async () => {
    fetch.mockResolvedValueOnce(success("already", true));
    expect(await identify(config, input)).toEqual({
      status: "identified",
      linked: "already",
      shared: true,
    });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("honors the relay's site allow list", async () => {
    expect(await identify({ ...config, sites: ["wst_other"] }, input)).toEqual({
      status: "skipped",
      reason: "site_not_allowed",
    });
    expect(fetch).not.toHaveBeenCalled();
    expect(await identify({ ...config, sites: [input.siteId] }, input)).toMatchObject({
      status: "identified",
    });
  });

  it.each([
    [401, "invalid_key"],
    [403, "forbidden"],
    [404, "not_found"],
    [409, "conflict"],
    [422, "validation_failed"],
    [429, "rate_limited"],
    [400, "unavailable"],
  ] as const)("returns a %s refusal with its safe code, without retrying", async (status, code) => {
    fetch.mockResolvedValueOnce(refusal(status, code));
    expect(await identify(config, input)).toEqual({ status: "refused", code });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it.each(["network", "internal", "unavailable", "bad_gateway"])(
    "retries %s once after the fixed delay, with the same body and key",
    async (failure) => {
      let firstSentAt = 0;
      fetch.mockImplementationOnce(async () => {
        firstSentAt = Date.now();
        if (failure === "network") throw new Error(`${KEY} ${VISITOR}`);
        return refusal(
          failure === "internal" ? 500 : failure === "unavailable" ? 503 : 502,
          failure,
        );
      });
      const pending = identify(config, input);
      await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
      // waitFor advances fake time while the real SHA-256 completes; measure from the first send.
      await vi.advanceTimersByTimeAsync(firstSentAt + retryMs - 1 - Date.now());
      expect(fetch).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(await pending).toEqual({ status: "identified", linked: "new", shared: false });
      expect(fetch).toHaveBeenCalledTimes(2);
      expect(request(1).headers.get("idempotency-key")).toBe(
        request().headers.get("idempotency-key"),
      );
      expect(request(1).body).toEqual(request().body);
    },
  );

  it.each(["network", "internal", "unavailable"])(
    "stops after a second %s failure",
    async (failure) => {
      if (failure === "network") fetch.mockRejectedValue(new Error(`${KEY} ${VISITOR}`));
      else
        fetch.mockImplementation(async () => refusal(failure === "internal" ? 500 : 503, failure));
      expect(await finishRetry(identify(config, input))).toEqual({ status: "failed" });
      expect(fetch).toHaveBeenCalledTimes(2);
      expect(request(1).headers.get("idempotency-key")).toBe(
        request().headers.get("idempotency-key"),
      );
    },
  );

  it("stops when the retry receives a refusal", async () => {
    fetch
      .mockResolvedValueOnce(refusal(503, "unavailable"))
      .mockResolvedValueOnce(refusal(404, "not_found"));
    expect(await finishRetry(identify(config, input))).toEqual({
      status: "refused",
      code: "not_found",
    });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it.each(["fetch", "body"])(
    "bounds each try when %s never settles, aborting both signals",
    async (part) => {
      fetch.mockImplementation(async () =>
        part === "fetch"
          ? await new Promise<Response>(() => {})
          : new Response(new ReadableStream({ start() {} })),
      );
      const pending = identify({ ...config, timeoutMs: 75 }, input);
      await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
      await vi.advanceTimersByTimeAsync(75);
      expect(request().init.signal?.aborted).toBe(true);
      await vi.advanceTimersByTimeAsync(retryMs);
      expect(fetch).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(75);
      expect(await pending).toEqual({ status: "failed" });
      expect(request(1).init.signal?.aborted).toBe(true);
    },
  );

  it("retries an interrupted success body with the same key", async () => {
    fetch.mockResolvedValueOnce(
      new Response(
        new ReadableStream({
          start(controller) {
            controller.error(new Error(`${KEY} ${VISITOR}`));
          },
        }),
      ),
    );
    expect(await finishRetry(identify(config, input))).toMatchObject({ status: "identified" });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(request(1).headers.get("idempotency-key")).toBe(
      request().headers.get("idempotency-key"),
    );
  });

  it.each(["stalled", "interrupted"])("never retries a 4xx with a %s body", async (failure) => {
    fetch.mockResolvedValueOnce(
      new Response(
        new ReadableStream({
          start(controller) {
            if (failure === "interrupted") controller.error(new Error(`${KEY} ${VISITOR}`));
          },
        }),
        { status: 403 },
      ),
    );
    const pending = identify({ ...config, timeoutMs: 75 }, input);
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    await vi.advanceTimersByTimeAsync(75);
    expect(await pending).toEqual({ status: "failed" });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("uses the relay's default timeout", async () => {
    fetch.mockImplementation(() => new Promise(() => {}));
    const pending = identify(config, input);
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    await vi.advanceTimersByTimeAsync(relayTimeoutMs + retryMs + relayTimeoutMs);
    expect(await pending).toEqual({ status: "failed" });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it.each([
    new Response("bad JSON"),
    success("edited"),
    Response.json({ linked: "new", shared: KEY }),
    refusal(403, KEY),
    new Response(null, { status: 302, headers: { location: `https://elsewhere.example/${KEY}` } }),
  ])("fails safely on an unexpected answer without retrying", async (response) => {
    fetch.mockResolvedValueOnce(response);
    expect(await identify(config, input)).toEqual({ status: "failed" });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it.each([
    { projectKey: `${KEY}\n` },
    { apiUrl: `https://${KEY}@api.example/` },
    { apiUrl: "http://remote.example" },
    { timeoutMs: 0 },
  ])("does not throw configuration values", async (change) => {
    await expect(identify({ ...config, ...change }, input)).resolves.toEqual({ status: "failed" });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("never throws a hashing failure or echoes its message", async () => {
    vi.spyOn(crypto.subtle, "digest").mockRejectedValueOnce(new Error(`${KEY} ${VISITOR}`));
    await expect(identify(config, input)).resolves.toEqual({ status: "failed" });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("hashes a stable, boundary-safe tuple, and changes the key for every changed component", async () => {
    const cases: IdentifyInput[] = [
      input,
      input,
      { ...input, siteId: `${input.siteId}x` },
      { ...input, cookieHeader: `lurk_vid=${VISITOR.replace("01234567", "11234567")}` },
      { ...input, user: `${input.user}x` },
      { ...input, siteId: `a:${VISITOR}:b`, user: "c" },
      { ...input, siteId: "a", user: `b:${VISITOR}:c` },
      { ...input, user: 'quotes"\\\u0000café' },
      { ...input, user: 'quotes"\\\u0000cafe\u0301' },
    ];
    for (const one of cases)
      expect(await identify(config, one)).toMatchObject({ status: "identified" });
    const keys = fetch.mock.calls.map((_, i) => request(i).headers.get("idempotency-key"));
    expect(keys[0]).toBe(keys[1]);
    expect(new Set(keys.slice(1)).size).toBe(cases.length - 1);
    expect(keys[0]).toBe(
      `web-identify-${createHash("sha256")
        .update(JSON.stringify([input.siteId, VISITOR, input.user]))
        .digest("hex")}`,
    );
    for (const key of keys) {
      expect(key).toMatch(/^web-identify-[a-f0-9]{64}$/);
      expect(key).not.toContain(KEY);
      expect(key).not.toContain(VISITOR);
    }
    // These two tuples collide under colon concatenation; JSON keeps their boundaries apart.
    expect([cases[5]?.siteId, VISITOR, cases[5]?.user].join(":")).toBe(
      [cases[6]?.siteId, VISITOR, cases[6]?.user].join(":"),
    );
    expect(keys[5]).not.toBe(keys[6]);
  });
});
