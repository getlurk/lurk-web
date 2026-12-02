// @vitest-environment node
import { createHash } from "node:crypto";
import { createServer, request as nodeRequest } from "node:http";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { relayIdentifyCookieHeaderBytes, relayIdentifyRetrySeconds } from "../limits.ts";
import { visitorIdOf } from "./cookie.ts";
import { type IdentifyConfig, type IdentifyInput, identify } from "./index.ts";

const KEY = ["identify", "test", "credential"].join("-");
const VISITOR = ["01234567", "89ab", "4cde", "8fab", "0123456789ab"].join("-");
const OTHER = VISITOR.replace("01234567", "11234567");
const config: IdentifyConfig = { projectKey: KEY, apiUrl: "https://api.example/" };
const input: IdentifyInput = {
  siteId: "wst_test_site",
  user: "signed-in-test-user",
  cookieHeader: `lurk_vid=${VISITOR}`,
};
const fetch = vi.fn<typeof globalThis.fetch>();

beforeEach(() => {
  fetch.mockReset().mockImplementation(async () => Response.json({ linked: "new", shared: false }));
  vi.stubGlobal("fetch", fetch);
});
afterEach(() => {
  if (vi.isFakeTimers()) expect(vi.getTimerCount()).toBe(0);
  vi.useRealTimers();
});

// Actual framework request shapes: Fetch Headers comma-join repeated Cookie headers; Node joins them with semicolons.
async function cookieHeader(adapter: string, values: string[]): Promise<string | null> {
  if (adapter !== "express") {
    const request = new Request("https://shop.example/sign-in", {
      headers: values.map((value) => ["Cookie", value]),
    });
    return request.headers.get("cookie");
  }
  const header = await new Promise<string | undefined>((resolve, reject) => {
    // Let the helper inspect headers larger than Node's normal HTTP parser limit.
    const server = createServer({ maxHeaderSize: 131_072 }, (req, res) => {
      resolve(req.headers.cookie);
      res.end();
      server.close();
    });
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("Expected a TCP port");
      nodeRequest(
        {
          host: "127.0.0.1",
          port: address.port,
          // Raw pairs send separate Cookie lines, rather than Node's client joining an array first.
          headers: ["Host", "127.0.0.1", ...values.flatMap((value) => ["Cookie", value])],
        },
        (res) => {
          if (res.statusCode !== 200) {
            server.close();
            reject(new Error("Cookie fixture request was refused"));
          }
          res.resume();
        },
      )
        .on("error", (error) => {
          server.close();
          reject(error);
        })
        .end();
    });
  });
  return header ?? null;
}

describe.each(["next", "express", "workers"])("identify cookies from %s", (adapter) => {
  it.each([
    ["two different visitors", [`lurk_vid=${VISITOR}; lurk_vid=${OTHER}`]],
    ["the same visitor twice", [`lurk_vid=${VISITOR}; lurk_vid=${VISITOR}`]],
    ["edited then valid", [`lurk_vid=edited; lurk_vid=${VISITOR}`]],
    ["valid then edited", [`lurk_vid=${VISITOR}; lurk_vid=edited`]],
    ["bare name then valid", [`lurk_vid; lurk_vid=${VISITOR}`]],
    ["valid then bare name", [`lurk_vid=${VISITOR}; lurk_vid`]],
    ["different visitors across headers", [`lurk_vid=${VISITOR}`, `lurk_vid=${OTHER}`]],
    ["same visitor across headers", [`lurk_vid=${VISITOR}`, `lurk_vid=${VISITOR}`]],
    ["edited then valid across headers", ["lurk_vid=edited", `lurk_vid=${VISITOR}`]],
    ["valid then edited across headers", [`lurk_vid=${VISITOR}`, "lurk_vid=edited"]],
    ["oversized padded visitor", [`lurk_vid=${" ".repeat(65_536)}${VISITOR}`]],
    ["padded visitor", [`lurk_vid= ${VISITOR}`]],
    ["padded cookie name", [`lurk_vid =${VISITOR}`]],
    ["non-ASCII cookie header", [`lurk_vid=${VISITOR}; other=é`]],
    ["comma after visitor", [`lurk_vid=${VISITOR}, other=cookie`]],
    [
      "oversized unrelated cookie",
      [`other=${"x".repeat(relayIdentifyCookieHeaderBytes)}; lurk_vid=${VISITOR}`],
    ],
  ])("skips %s without calling Lurk", async (_, headers) => {
    const raw = await cookieHeader(adapter, headers);
    expect(await identify(config, { ...input, cookieHeader: raw })).toEqual({
      status: "skipped",
      reason: "no_visitor",
    });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("accepts the header bound and skips one byte beyond it", async () => {
    const prefix = `${input.cookieHeader}; other=`;
    const header = prefix + "x".repeat(relayIdentifyCookieHeaderBytes - prefix.length);
    expect(
      await identify(config, { ...input, cookieHeader: await cookieHeader(adapter, [header]) }),
    ).toMatchObject({ status: "identified" });
    fetch.mockClear();
    expect(
      await identify(config, {
        ...input,
        cookieHeader: await cookieHeader(adapter, [`${header}x`]),
      }),
    ).toEqual({ status: "skipped", reason: "no_visitor" });
    expect(fetch).not.toHaveBeenCalled();
  });
});

it("leaves collection's first-valid and padded-cookie parsing unchanged", () => {
  for (const header of [
    `lurk_vid=${VISITOR}; lurk_vid=${OTHER}`,
    `lurk_vid=edited; lurk_vid=${VISITOR}`,
    `lurk_vid=${" ".repeat(65_536)}${VISITOR}`,
  ])
    expect(visitorIdOf(header)).toBe(VISITOR);
});

describe("identify input snapshots", () => {
  beforeEach(() => vi.useFakeTimers());

  it.each(["siteId", "user", "cookieHeader"] as const)(
    "rejects non-string %s without coercion or sending",
    async (field) => {
      for (const value of [
        undefined,
        7,
        new String("edited"),
        {
          toString() {
            throw new Error("Do not coerce");
          },
        },
      ]) {
        expect(
          await identify(config, { ...input, [field]: value } as unknown as IdentifyInput),
        ).toEqual({ status: "failed" });
      }
      if (field !== "cookieHeader")
        expect(
          await identify(config, { ...input, [field]: null } as unknown as IdentifyInput),
        ).toEqual({ status: "failed" });
      expect(fetch).not.toHaveBeenCalled();
    },
  );

  it.each([
    { projectKey: new String(KEY) },
    { apiUrl: new URL("https://api.example/") },
    { timeoutMs: "75" },
    { sites: input.siteId },
    { sites: [new String(input.siteId)] },
  ])("rejects non-primitive configuration: %o", async (change) => {
    expect(await identify({ ...config, ...change } as unknown as IdentifyConfig, input)).toEqual({
      status: "failed",
    });
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each(["mutable properties", "getters"])(
    "keeps the original tuple, allow-list and connection on both tries with %s",
    async (kind) => {
      const currentInput = { ...input };
      const currentConfig = { ...config, sites: [input.siteId], timeoutMs: 75 };
      const calls = new Map<string, number>();
      function getters<T extends object>(object: T): T {
        return Object.defineProperties(
          {},
          Object.fromEntries(
            Object.keys(object).map((field) => [
              field,
              {
                get() {
                  calls.set(field, (calls.get(field) ?? 0) + 1);
                  return object[field as keyof T];
                },
              },
            ]),
          ),
        ) as T;
      }
      const realDigest = crypto.subtle.digest.bind(crypto.subtle);
      let release!: () => void;
      const barrier = new Promise<void>((resolve) => {
        release = resolve;
      });
      vi.spyOn(crypto.subtle, "digest").mockImplementationOnce(async (algorithm, data) => {
        await barrier;
        return realDigest(algorithm, data);
      });
      fetch.mockRejectedValueOnce(new Error("Temporary failure"));
      const pending = identify(
        kind === "getters" ? getters(currentConfig) : currentConfig,
        kind === "getters" ? getters(currentInput) : currentInput,
      );
      expect(fetch).not.toHaveBeenCalled();
      currentInput.siteId = "wst_outside_allowed_site";
      currentInput.user = "other-signed-in-user";
      currentInput.cookieHeader = `lurk_vid=${OTHER}`;
      currentConfig.sites.splice(0, 1, currentInput.siteId);
      currentConfig.projectKey = "changed-test-credential";
      currentConfig.apiUrl = "https://changed.example/";
      currentConfig.timeoutMs = 1;
      release();
      await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
      await vi.advanceTimersByTimeAsync(relayIdentifyRetrySeconds * 1_000);
      expect(await pending).toEqual({ status: "identified", linked: "new", shared: false });
      expect(fetch).toHaveBeenCalledTimes(2);
      const expectedKey = `web-identify-${createHash("sha256")
        .update(JSON.stringify([input.siteId, VISITOR, input.user]))
        .digest("hex")}`;
      for (const [url, init] of fetch.mock.calls) {
        expect(url).toBe("https://api.example/v1/web/identify");
        expect(JSON.parse(String(init?.body))).toEqual({
          site_id: input.siteId,
          visitor_id: VISITOR,
          user: input.user,
        });
        expect(new Headers(init?.headers).get("idempotency-key")).toBe(expectedKey);
        expect(new Headers(init?.headers).get("authorization")).toBe(`Bearer ${KEY}`);
      }
      if (kind === "getters")
        expect(Object.fromEntries(calls)).toEqual({
          siteId: 1,
          user: 1,
          cookieHeader: 1,
          projectKey: 1,
          apiUrl: 1,
          timeoutMs: 1,
          sites: 1,
        });
    },
  );

  it("keeps the original timeout after configuration changes while hashing", async () => {
    const currentConfig = { ...config, timeoutMs: 75 };
    const realDigest = crypto.subtle.digest.bind(crypto.subtle);
    vi.spyOn(crypto.subtle, "digest").mockImplementationOnce(async (algorithm, data) => {
      currentConfig.timeoutMs = 1;
      return realDigest(algorithm, data);
    });
    fetch.mockImplementation(() => new Promise(() => {}));
    const pending = identify(currentConfig, input);
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    await vi.advanceTimersByTimeAsync(1);
    expect(fetch.mock.calls[0]?.[1]?.signal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(74);
    expect(fetch.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
    await vi.advanceTimersByTimeAsync(relayIdentifyRetrySeconds * 1_000);
    expect(fetch).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(fetch.mock.calls[1]?.[1]?.signal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(74);
    expect(await pending).toEqual({ status: "failed" });
  });

  it("does not let a changing site getter bypass the original allow-list refusal", async () => {
    const siteId = vi
      .fn()
      .mockReturnValueOnce("wst_outside_allowed_site")
      .mockReturnValue(input.siteId);
    const sites = vi
      .fn()
      .mockReturnValueOnce([input.siteId])
      .mockReturnValue(["wst_outside_allowed_site"]);
    expect(
      await identify(
        {
          ...config,
          get sites() {
            return sites();
          },
        },
        {
          ...input,
          get siteId() {
            return siteId();
          },
        },
      ),
    ).toEqual({ status: "skipped", reason: "site_not_allowed" });
    expect(siteId).toHaveBeenCalledTimes(1);
    expect(sites).toHaveBeenCalledTimes(1);
    expect(fetch).not.toHaveBeenCalled();
  });
});
