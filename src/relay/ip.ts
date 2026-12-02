/**
 * The visitor's IP address, from the one header the brand named. No fallback to another header or to the socket address: a missing or
 * malformed value is `null`, and the relay answers 400. Pure string checks, no `node:net`, so the same code runs in Workers.
 */

const OCTET = "(?:25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)";
const IPV4 = new RegExp(`^${OCTET}(?:\\.${OCTET}){3}$`);
const GROUP = /^[0-9a-fA-F]{1,4}$/;

/** A plain IPv4 or IPv6 address as Lurk accepts it: no port, no brackets, no zone, no leading zeros in IPv4. */
export function isIp(value: string): boolean {
  if (value.length === 0 || value.length > 45) return false;
  if (IPV4.test(value)) return true;
  if (!value.includes(":")) return false;
  const halves = value.split("::");
  if (halves.length > 2) return false;
  const groups = (part: string) => (part === "" ? [] : part.split(":"));
  const head = groups(halves[0] ?? "");
  const tail = halves.length === 2 ? groups(halves[1] ?? "") : [];
  const all = [...head, ...tail];
  // An IPv4 tail counts as two groups and may only be the last thing written (never before the `::`).
  const last = halves.length === 2 ? tail.at(-1) : head.at(-1);
  const v4 = last !== undefined && IPV4.test(last);
  const hex = v4 ? all.slice(0, -1) : all;
  if (!hex.every((group) => GROUP.test(group))) return false;
  const count = hex.length + (v4 ? 2 : 0);
  return halves.length === 2 ? count <= 7 : count === 8;
}

/** How the relay reads the address: one header, and for `x-forwarded-for` the entry `hops` from the right. */
export interface IpSource {
  header: string;
  /** Set only for `x-forwarded-for`: how many proxies the brand runs. */
  hops?: number;
}

export function visitorIp(headers: Headers, source: IpSource): string | null {
  const raw = headers.get(source.header);
  if (raw === null) return null;
  if (source.hops === undefined) {
    const value = raw.trim();
    return isIp(value) ? value : null;
  }
  // Each proxy appends the address it received from, so the rightmost `hops` entries were written by the brand's own proxies and the
  // one they name is the visitor's. Anything left of it was sent by the visitor and is never read.
  const entries = raw.split(",").map((entry) => entry.trim());
  if (entries.length < source.hops) return null;
  const value = entries[entries.length - source.hops] ?? "";
  return isIp(value) ? value : null;
}
