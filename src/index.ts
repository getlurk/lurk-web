import { watchLinks } from "./auto.ts";
import { createLurk } from "./core.ts";

/**
 * `@getlurk/web`: page views and custom events from the browser, sent to a relay on the site's own domain. The object is made in
 * `core.ts`; this entry gives it the automatic events built in: they are always part of this entry (about 400 bytes) and run only
 * when `outboundLinks` or `fileDownloads` is set.
 */
export type { Automatic, Lurk, LurkConfig, LurkProperties } from "./core.ts";

export const lurk = createLurk(watchLinks);
