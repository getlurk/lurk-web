import { createLurk, type Lurk, type LurkConfig } from "./core.ts";

/**
 * The script tag entry, built to `dist/lurk.js`: it sets `window.lurk` and starts
 * from its own `data-` attributes, so the page needs no inline code:
 * `<script async src="/api/lurk/script.js" data-site="SITE_ID" data-endpoint="/api/lurk"></script>`.
 * Hosted collection, with no relay: `data-key="lurk_wk_..."` and `data-endpoint` the absolute URL of Lurk's collector.
 * Also read: `data-page-views="manual"`, `data-outbound-links="true"`, `data-file-downloads="true"`, `data-batch-size`,
 * `data-max-value-length`, `data-debug="true"`. The two automatic events are a second file, `auto.js` beside this one, added to the
 * page only when one of them is asked for (`auto-tag.ts`).
 */
declare global {
  interface Window {
    lurk: Lurk;
  }
}

/**
 * The integrity hash of the `auto.js` built beside this file (`sha384-...`), written in by the build (`tsdown.config.ts`). The second
 * file is added with it in hosted collection, so a browser runs no other bytes under that name from Lurk's collector.
 */
declare const __LURK_AUTO_INTEGRITY__: string;

const script = document.currentScript as HTMLScriptElement | null;
const data = script?.dataset;
window.lurk = createLurk((outboundLinks, fileDownloads) => {
  const url = new URL("auto.js", script?.src || location.href).href;
  // Only this exact sibling URL may become a TrustedScriptURL; never data supplied by a server.
  const types = (
    window as Window & {
      trustedTypes?: {
        createPolicy: (
          name: string,
          rules: { createScriptURL: (value: string) => string },
        ) => { createScriptURL: (value: string) => unknown };
      };
    }
  ).trustedTypes;
  const src = types
    ? types
        .createPolicy("lurk-web", {
          createScriptURL(value) {
            if (value !== url) throw new TypeError("Unexpected script URL");
            return value;
          },
        })
        .createScriptURL(url)
    : url;
  const file = Object.assign(document.createElement("script"), {
    async: true,
    src,
  });
  // Hosted collection only: Lurk's collector serves both files under one version and answers with CORS, which a hash on a file from
  // another origin needs. A relay's tag, or a copy on a host of the site's own that sends no CORS header, adds it as before.
  if (data?.key)
    Object.assign(file, { integrity: __LURK_AUTO_INTEGRITY__, crossOrigin: "anonymous" });
  Object.assign(file.dataset, { outboundLinks, fileDownloads });
  document.head.append(file);
});
if (data?.site)
  window.lurk.init({
    site: data.site,
    endpoint: data.endpoint,
    key: data.key,
    // Anything but "manual" counts page views by itself.
    pageViews: data.pageViews as LurkConfig["pageViews"],
    outboundLinks: data.outboundLinks === "true",
    fileDownloads: data.fileDownloads === "true",
    batchSize: Number(data.batchSize || NaN),
    maxValueLength: Number(data.maxValueLength || NaN),
    debug: data.debug === "true",
  });
