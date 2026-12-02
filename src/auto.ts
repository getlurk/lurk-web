import type { Automatic } from "./core.ts";

/**
 * The automatic events, off unless the brand asks. Their names and property names
 * are the default tracking plan's (`WEB_DEFAULT_TRACKING_PLAN`; a test in Lurk's own repository ties them): a site declares them, or
 * Lurk rejects the hit whole.
 */
const FILE_EXTENSIONS =
  /\.(pdf|zip|csv|xlsx?|docx?|pptx?|dmg|exe|msi|rar|7z|gz|tar|mp3|mp4|wav|mov|avi)$/i;

export const watchLinks: Automatic = (outbound, downloads, track) => {
  document.addEventListener(
    "click",
    (event) => {
      const link = (event.target as Element | null)?.closest?.<HTMLAnchorElement>("a[href]");
      if (!link || !/^https?:$/.test(link.protocol)) return;
      if (outbound && link.hostname !== location.hostname)
        track("outbound_link", { host: link.hostname });
      const ext = FILE_EXTENSIONS.exec(link.pathname)?.[1];
      if (downloads && ext)
        track("file_download", { file_path: link.pathname, file_ext: ext.toLowerCase() });
    },
    true,
  );
};
