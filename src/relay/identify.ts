import * as LIMITS from "../limits.ts";
import { connectionSettings } from "./connection.ts";
import { visitorIdOf } from "./cookie.ts";
import type { RelayConfig } from "./index.ts";

/** Use the same server-only configuration as your relay; no address header is needed for identification. */
export type IdentifyConfig = Pick<RelayConfig, "projectKey" | "apiUrl" | "timeoutMs" | "sites">;

export interface IdentifyInput {
  siteId: string;
  /** From your authenticated server session, never a user field supplied by the browser. Same identifier as in your events. */
  user: string;
  /** The raw Cookie header: Request.headers.get("cookie") or Express's req.headers.cookie ?? null. */
  cookieHeader: string | null;
}

// A closed list, rather than returning arbitrary upstream text as a code. No runtime dependency on Lurk's private packages.
const ERROR_CODES = [
  "invalid_json",
  "invalid_key",
  "forbidden",
  "approval_required",
  "not_found",
  "idempotency_conflict",
  "conflict",
  "insufficient_balance",
  "reference_used",
  "validation_failed",
  "rate_limited",
  "internal",
  "unavailable",
] as const;

type ApiErrorCode = (typeof ERROR_CODES)[number];

export type IdentifyResult =
  | { status: "identified"; linked: "new" | "already"; shared: boolean }
  | { status: "skipped"; reason: "no_visitor" | "site_not_allowed" }
  | { status: "refused"; code: ApiErrorCode }
  | { status: "failed" };

type Attempt = { result: IdentifyResult; retry: boolean };
const failed = (retry = false): Attempt => ({ result: { status: "failed" }, retry });

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : undefined;
}

/** The tuple encoding preserves field boundaries, empty strings and Unicode; no raw identifier goes in the header. */
async function keyOf(site: string, visitor: string, user: string): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify([site, visitor, user]));
  const hash = await globalThis.crypto.subtle.digest("SHA-256", bytes);
  return `web-identify-${Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, "0")).join("")}`;
}

async function attempt(
  connection: ReturnType<typeof connectionSettings>,
  body: string,
  key: string,
): Promise<Attempt> {
  const controller = new AbortController();
  let retryable = true;
  let timer: ReturnType<typeof setTimeout> | undefined;
  // The deadline covers the body too, and bounds the attempt even if a custom fetch ignores its AbortSignal.
  const deadline = new Promise<Attempt>((resolve) => {
    timer = setTimeout(() => {
      resolve(failed(retryable));
      controller.abort();
    }, connection.timeout);
  });
  async function send(): Promise<Attempt> {
    let response: Response;
    try {
      response = await globalThis.fetch(`${connection.apiUrl}/v1/web/identify`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${connection.key}`,
          "content-type": "application/json",
          accept: "application/json",
          "idempotency-key": key,
        },
        body,
        redirect: "manual",
        signal: controller.signal,
      });
    } catch {
      return failed(true);
    }
    // Includes `internal` (500), including a gate timeout, and `unavailable` (503).
    if (response.status >= 500 && response.status <= 599) {
      void response.body?.cancel().catch(() => undefined);
      return failed(true);
    }
    if (response.status !== 200 && (response.status < 400 || response.status >= 500)) {
      void response.body?.cancel().catch(() => undefined);
      return failed();
    }
    // Once a 4xx arrived, even an unreadable or stalled refusal body must not cause a retry.
    retryable = response.status === 200;
    let text: string;
    try {
      text = await response.text();
    } catch {
      return failed(retryable);
    }
    let value: Record<string, unknown> | undefined;
    try {
      value = record(JSON.parse(text));
    } catch {
      return failed();
    }
    if (response.status === 200) {
      if (
        (value?.linked === "new" || value?.linked === "already") &&
        typeof value.shared === "boolean"
      )
        return {
          result: { status: "identified", linked: value.linked, shared: value.shared },
          retry: false,
        };
      return failed();
    }
    const code = record(value?.error)?.code;
    if (ERROR_CODES.some((known) => known === code))
      return { result: { status: "refused", code: code as ApiErrorCode }, retry: false };
    return failed();
  }
  try {
    return await Promise.race([send(), deadline]);
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}

/**
 * After sign-in, tell Lurk which of your users this consenting visitor is. Server-only; never mount this as a browser route.
 * Reads the relay's cookie without making an id or writing a cookie. Expected failures return a safe result, never Lurk's message,
 * the cookie, or the key. Network failures, timeouts and 5xx get one retry after two seconds, with the same idempotency key;
 * every 4xx (including not_found and rate_limited) is final. A failed identify must never fail your sign-in.
 */
export async function identify(
  config: IdentifyConfig,
  input: IdentifyInput,
): Promise<IdentifyResult> {
  try {
    // Read caller-owned properties once, before hashing yields (getters must not change the validated tuple).
    const { siteId, user, cookieHeader } = input;
    const { projectKey, apiUrl, timeoutMs, sites } = config;
    if (
      typeof siteId !== "string" ||
      typeof user !== "string" ||
      (cookieHeader !== null && typeof cookieHeader !== "string") ||
      typeof projectKey !== "string" ||
      (apiUrl !== undefined && typeof apiUrl !== "string") ||
      (timeoutMs !== undefined && typeof timeoutMs !== "number") ||
      (sites !== undefined && !Array.isArray(sites))
    )
      return { status: "failed" };
    const allowedSites = sites === undefined ? undefined : [...sites];
    if (allowedSites?.some((site) => typeof site !== "string")) return { status: "failed" };
    const visitor = visitorIdOf(cookieHeader, true);
    if (!visitor) return { status: "skipped", reason: "no_visitor" };
    if (allowedSites && !allowedSites.includes(siteId))
      return { status: "skipped", reason: "site_not_allowed" };
    const connection = connectionSettings({
      projectKey,
      ...(apiUrl === undefined ? {} : { apiUrl }),
      ...(timeoutMs === undefined ? {} : { timeoutMs }),
    });
    const body = JSON.stringify({ site_id: siteId, visitor_id: visitor, user });
    const key = await keyOf(siteId, visitor, user);
    for (let tries = 0; ; tries++) {
      const answer = await attempt(connection, body, key);
      if (!answer.retry || tries >= LIMITS.relayIdentifyRetries) return answer.result;
      await new Promise((resolve) => setTimeout(resolve, LIMITS.relayIdentifyRetrySeconds * 1_000));
    }
  } catch {
    return { status: "failed" };
  }
}
