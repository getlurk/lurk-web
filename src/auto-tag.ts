import { watchLinks } from "./auto.ts";
import type { Lurk } from "./core.ts";

/**
 * The automatic events as a file of their own, built to `dist/auto.js`: the script tag
 * file adds this script to the page when `data-outbound-links` or `data-file-downloads` asks for it, naming the two in its own
 * `data-` attributes. It sends through `window.lurk`, so opt-out, GPC and every limit apply as for any `lurk.track`.
 */
const data = (document.currentScript as HTMLScriptElement | null)?.dataset;
const lurk = (window as Window & { lurk?: Lurk }).lurk;
if (data && lurk)
  watchLinks(data.outboundLinks === "true", data.fileDownloads === "true", (name, properties) =>
    lurk.track(name, properties),
  );
