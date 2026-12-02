import { relayTimeoutMs } from "../limits.ts";

/** The connection settings shared by collection and server-side identification. Never filled from a browser's body. */
interface ConnectionConfig {
  projectKey: string;
  apiUrl?: string;
  timeoutMs?: number;
}

const LOOPBACK = ["localhost", "127.0.0.1", "[::1]"];

function fail(message: string): never {
  throw new Error(`@getlurk/web relay: ${message}`);
}

/** Startup validation shared with the relay. All messages are fixed text: no credential or request value can escape here. */
export function connectionSettings(config: ConnectionConfig) {
  if (typeof config?.projectKey !== "string" || config.projectKey.trim() === "")
    fail("projectKey is required (from your server's environment).");
  if (!/^[\x21-\x7e]+$/.test(config.projectKey))
    fail(
      "projectKey holds whitespace or a control character (a trailing newline from an env file?).",
    );
  let api: URL;
  try {
    api = new URL(config.apiUrl ?? "https://api.getlurk.com");
  } catch {
    fail("apiUrl is not a URL.");
  }
  if (api.search || api.hash || api.username || api.password)
    fail("apiUrl must have no query, fragment, user or password.");
  if (api.protocol !== "https:" && !(api.protocol === "http:" && LOOPBACK.includes(api.hostname)))
    fail("apiUrl must be https (the project key travels on it); http only to localhost.");
  const timeout = config.timeoutMs ?? relayTimeoutMs;
  if (!Number.isFinite(timeout) || timeout <= 0) fail("timeoutMs must be a positive number.");
  return {
    key: config.projectKey,
    apiUrl: `${api.origin}${api.pathname.replace(/\/+$/, "")}`,
    timeout,
  };
}
