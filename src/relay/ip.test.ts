// @vitest-environment node
import { isIP } from "node:net";
import { describe, expect, it } from "vitest";
import { isIp, visitorIp } from "./ip.ts";

/**
 * The relay's own address check, which must agree with what Lurk accepts (`node:net`'s `isIP`, `canonicalWebIp` in Lurk's web module)
 * without importing `node:net`, so it runs in Workers. Failure modes: a value Lurk
 * refuses is forwarded (a Lurk call wasted, 400 anyway), or a real address is refused (the visitor is never counted); a port, a zone
 * or a list slips through as one address.
 */
const CASES = [
  "203.0.113.7",
  "0.0.0.0",
  "255.255.255.255",
  "256.1.1.1",
  "01.2.3.4",
  "1.2.3",
  "1.2.3.4.5",
  "1.2.3.4:80",
  " 1.2.3.4",
  "::",
  "::1",
  "1::",
  "2001:db8::1",
  "2001:DB8:0:0:0:0:0:1",
  "1:2:3:4:5:6:7:8",
  "1:2:3:4:5:6:7::",
  "::2:3:4:5:6:7:8",
  "1:2:3:4:5:6:7:8:9",
  "1:2:3:4:5:6:7:8::",
  "1::2::3",
  ":1:2:3:4:5:6:7",
  "1:2:3:4:5:6:7:",
  "12345::",
  "::ffff:1.2.3.4",
  "::ffff:01.2.3.4",
  "1:2:3:4:5:6:1.2.3.4",
  "1:2:3:4:5:6:7:1.2.3.4",
  "1.2.3.4::",
  "1.2.3.4::1",
  "fe80::1%eth0",
  "[::1]",
  "g::1",
  "",
  "unknown",
  "1.2.3.4, 5.6.7.8",
];

describe("isIp", () => {
  // Lurk's own rule (`canonicalWebIp`): `node:net` without a zone, at most 45 characters.
  const lurkTakes = (value: string) =>
    isIP(value) !== 0 && !value.includes("%") && value.length <= 45;

  it.each(CASES)("agrees with Lurk on %j", (value) => {
    expect(isIp(value)).toBe(lurkTakes(value));
  });

  it("refuses an address longer than Lurk takes", () => {
    expect(isIp(`::ffff:${"0:".repeat(20)}1`)).toBe(false);
  });
});

describe("visitorIp", () => {
  const headers = (value: string) => new Headers({ "x-forwarded-for": value });

  it("takes the entry `hops` from the right and never what the visitor put on the left", () => {
    const source = { header: "x-forwarded-for", hops: 1 };
    expect(visitorIp(headers("6.6.6.6, 203.0.113.7"), source)).toBe("203.0.113.7");
    expect(visitorIp(headers("203.0.113.7"), source)).toBe("203.0.113.7");
    const two = { header: "x-forwarded-for", hops: 2 };
    expect(visitorIp(headers("6.6.6.6, 203.0.113.7, 10.0.0.1"), two)).toBe("203.0.113.7");
  });

  it("refuses a list shorter than the hops, an empty entry and a value that is not an address", () => {
    expect(visitorIp(headers("203.0.113.7"), { header: "x-forwarded-for", hops: 2 })).toBeNull();
    expect(visitorIp(headers("203.0.113.7, "), { header: "x-forwarded-for", hops: 1 })).toBeNull();
    expect(visitorIp(headers("unknown"), { header: "x-forwarded-for", hops: 1 })).toBeNull();
    expect(visitorIp(new Headers(), { header: "x-forwarded-for", hops: 1 })).toBeNull();
  });

  it("reads a single-address header as one address, never as a list", () => {
    const source = { header: "cf-connecting-ip" };
    expect(visitorIp(new Headers({ "cf-connecting-ip": "203.0.113.7" }), source)).toBe(
      "203.0.113.7",
    );
    expect(
      visitorIp(new Headers({ "cf-connecting-ip": "6.6.6.6, 203.0.113.7" }), source),
    ).toBeNull();
  });
});
