/**
 * Who is never counted. A browser that sends Global Privacy Control or
 * Do Not Track, and a visitor who opted out on this site. The opt-out is the only thing the script ever stores on the device.
 */

/** The `localStorage` key of the visitor's opt-out. A brand's privacy notice names it. */
const OPT_OUT_KEY = "lurk_optout";

/**
 * Deletes the relay's visitor id cookie `lurk_vid`, path `/` (plan decisions 2 and 3): the host-only one, then one set with a
 * `Domain` of the page's host or any parent of it (`www.shop.example`, then `shop.example`; never the last label), since the relay
 * may name a parent domain (`cookieDomain`) the page does not know. A browser ignores a write for a domain it would refuse (a public
 * suffix such as `co.uk`, an address), so the extra writes change nothing else.
 * It never throws: a sandboxed frame that refuses cookies throws on the write, and that is caught here, so no caller can pass the
 * throw on (the end of `flush` in `queue.ts` runs in a promise nobody awaits, where a throw would reject into the page).
 */
export function clearVisitorId(): void {
  try {
    // Each turn deletes with the scope of the last one, then moves one label up: host-only, `www.shop.example`, `shop.example`.
    for (
      let domain = location.hostname, scope = "";
      // biome-ignore lint/suspicious/noAssignInExpressions: the write in the loop's test is about 8 bytes gzipped smaller than a body with a `break`
      (document.cookie = `lurk_vid=;max-age=0;path=/${scope}`), domain.includes(".");
      domain = domain.replace(/.*?\./, "")
    )
      scope = `;domain=${domain}`;
  } catch {}
}

/** True when the browser asks not to be tracked: Global Privacy Control, or Do Not Track set to "1". */
export function privacySignal(): boolean {
  const nav = navigator as Navigator & { globalPrivacyControl?: boolean };
  return nav.globalPrivacyControl === true || nav.doNotTrack === "1";
}

/** True when the visitor opted out on an earlier page load. Blocked storage reads as not opted out. */
export function storedOptOut(): boolean {
  try {
    return localStorage.getItem(OPT_OUT_KEY) === "1";
  } catch {
    return false;
  }
}

/** Keeps or removes the opt-out. With storage blocked it holds for this page load only (the caller keeps it in memory). */
export function storeOptOut(on: boolean): void {
  try {
    if (on) localStorage.setItem(OPT_OUT_KEY, "1");
    else localStorage.removeItem(OPT_OUT_KEY);
  } catch {}
}
