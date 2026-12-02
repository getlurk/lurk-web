# @getlurk/web

Web analytics for your own site: page views and custom events from the browser, sent to a small relay on your own domain, which adds what only a server knows and passes the batch to Lurk. No cookie, no visitor id, nothing on the device except a visitor's own opt-out.

**Status: not released.** `@getlurk/web` is not on npm yet, and `web.collect`, the Lurk operation the relay calls, is not switched on in production. This README describes the package as it is built. The commands below work once the first version is published.

```bash
npm install @getlurk/web
```

The package has two halves:

- **The script** runs in the visitor's browser. At most 3.5 KB gzipped (the package's tests fail over it), no dependency.
- **The relay helpers** run on your server (`@getlurk/web/relay`, `/next`, `/express`, `/workers`). They keep your project key on the server and take the visitor's address only from the header you name. The browser files never include them.

## Before you start

1. In the dashboard, add a site and give it its allowed origins. Copy the site's id.
2. **Check that `page_view` is declared in the site's tracking plan.** A site that has not declared `page_view` counts nothing, and the script goes quiet for the whole page load, so custom events are lost too. A site made after the default tracking plan shipped has it (see "The default tracking plan"). A site made before that, or one whose tracking plan you edited, may not.
3. Keep a project key (`lurk_sk_...`) in your server's environment. It never goes into the page.

## Install with a script tag

Put the relay on your own domain (below) and add one tag. The relay serves the script, so it is always the version that matches the relay:

```html
<script async src="/api/lurk/script.js" data-site="SITE_ID" data-endpoint="/api/lurk"></script>
```

The tag reads its own `data-` attributes and calls `lurk.init`. No inline code is needed, and `window.lurk` is set.

| Attribute | Default | What it does |
| --- | --- | --- |
| `data-site` | none | The site's id. Required: without it nothing starts. |
| `data-endpoint` | `/api/lurk` | Where the relay lives. With `data-key`, Lurk's collector: `https://in.getlurk.com/w`. |
| `data-key` | none | The site key, for hosted collection without a relay (see "Hosted collection"). |
| `data-page-views` | automatic | `manual` leaves every page view to `lurk.page()`. |
| `data-outbound-links` | `false` | `true` sends `outbound_link` on a click to another host. |
| `data-file-downloads` | `false` | `true` sends `file_download` on a click to a known file type. |
| `data-batch-size` | `10` | Hits per request, 1 to 50. |
| `data-max-value-length` | `255` | A longer text value is cut to this, 1 to 1,024. |
| `data-debug` | `false` | `true` prints dropped hits and deferred batches to the console. |

`data-outbound-links` and `data-file-downloads` make the tag add a second file, `auto.js`, next to itself (see "Your own copy of the files").

## Hosted collection

**Not switched on yet.** Lurk's hosted collector is built but not available in any environment. This section describes how it will work.

With hosted collection, the visitor's browser sends hits straight to Lurk. You add one script tag and run nothing yourself.

Use a relay when you can. A relay runs on your own domain, so fewer requests are blocked, and your project key stays on your server.

Allowing `in.getlurk.com` in `connect-src` allows every Lurk project, including an attacker's collector. Pages with payment or login forms should use the relay with `connect-src 'self'`. If you cannot run a relay, serve your own copy of both script files (below); self-hosting the files alone does not make a hosted collection endpoint first-party. Do not load this script through a tag manager's custom HTML: that can drop SRI and gives container editors control of the tag.

```html
<script async src="https://in.getlurk.com/w/0.1.3/lurk.js" integrity="sha384-G/uT6AcDNa+JGSZ+sTBrn29vID37/GeISPBDe9XTu3MjElHH15LY0p5CYgvqmBCi" crossorigin="anonymous"
  data-site="SITE_ID" data-key="SITE_KEY" data-endpoint="https://in.getlurk.com/w"></script>
```

- `data-key` is the site's site key (`lurk_wk_...`). This key is public. It can only add visits to this site. It cannot read anything.
- `data-endpoint` must be the collector's full address, `https://in.getlurk.com/w`. The script posts to `/w/collect` there.
- Hits are accepted only from the site's allowed origins. Any other origin is refused, and nothing is counted.
- A file under a version never changes, so the tag can pin it with `integrity`, the SHA-384 hash of that version's `lurk.js`. `crossorigin="anonymous"` lets the browser check it. A new version reaches your site only when you change the tag. The script loads `auto.js` from the same version's folder with that file's own hash, so the browser checks it too and runs no other file under that name.
- The script sends the same body as to a relay, with the key added, as `text/plain`, so the browser sends it without asking first (no preflight request). Lurk sets no cookie and reads none.
- Hosted collection counts visits without cookies. It cannot link a visitor to a member. `lurk.consent(true)` changes nothing here: no visitor id is kept.
- A browser that reports Global Privacy Control or Do Not Track sends nothing at all. A readable 204 also stops the script for that page load, covering a privacy header the browser did not report to the script.
- A readable refusal of the key (403), or an oversized body (413), stops requests for the page load. A malformed body (400) is dropped and later hits can still be sent.
- If the browser cannot read an answer on the ordinary fetch/retry path (a blocked request or a network failure), the script sends the same body again once, after 5 seconds, then drops it. After two bodies in a row end this way, it stops for the page load. Any readable answer resets that count. Nothing is saved for the next page load.
- Page-hide beacons and their one-shot fetch fallback do not update this count or process refusals, even a readable 403. Hiding the page does not cancel an outstanding retry backoff; a bounded retry can run while hidden or after the page resumes.
- A readable 429 retries at most three times using `Retry-After`, capped at 60 seconds; a readable 503 retries after 1, 5 and 30 seconds. Then the body is dropped and later hits can still be sent.
- Lurk reads the visitor's address, user agent and country from the request itself. The page sends none of them.
- Hosted collection is limited to 600 requests a minute for each site and 1,200 for the project, counted apart from a relay's, and to 300 a minute from one address.

With a content security policy, allow Lurk's host for the script and for its requests:

```text
script-src https://in.getlurk.com/w/0.1.3/; connect-src https://in.getlurk.com
```

## Install with a bundler

```ts
import { lurk } from "@getlurk/web";

lurk.init({ site: "SITE_ID", endpoint: "/api/lurk", outboundLinks: true });

lurk.track("signup_started", { plan: "pro", seats: 3, trial: true });
```

```ts
import type { Lurk, LurkConfig, LurkProperties } from "@getlurk/web";
```

| Call | What it does |
| --- | --- |
| `lurk.init(config)` | Starts counting. When the browser sends Global Privacy Control or Do Not Track, or the visitor opted out, it only deletes the cookie `lurk_vid` if there is one. |
| `lurk.page(path?)` | Sends a page view of `path`, or of the current page. |
| `lurk.track(name, properties?)` | Sends a custom event. Property values are text, numbers or booleans. |
| `lurk.consent(given)` | Tells your relay whether it may keep a visitor id (see "Privacy"). |
| `lurk.optout(on?)` | Stops counting this visitor now and on later page loads. `lurk.optout(false)` undoes it. |
| `lurk.reset()` | Forgets the current visit. The next hit starts a new one. Call it on logout. |

Every call is safe at any time: before `init`, twice, on the server, or for a visitor who is not counted. None of them throws and none returns a promise.

`LurkConfig`:

| Option | Default | What it does |
| --- | --- | --- |
| `site` | none | The site's id. Required. |
| `endpoint` | `"/api/lurk"` | Where the relay lives. With `key`, Lurk's collector: `"https://in.getlurk.com/w"`. |
| `key` | none | The site key, for hosted collection without a relay (see "Hosted collection"). |
| `pageViews` | `"auto"` | `"auto"` sends a page view at `init` and on every change of the path (it wraps `history.pushState` and `replaceState` and listens for `popstate`). `"manual"` leaves it to `lurk.page()`. A change of only the query or the hash sends nothing. A hash-based router must use `"manual"`. |
| `captureReferrer` | `true` | Set to `false` when starting after a client-side navigation to omit the document referrer. Campaign tags and click IDs still come from the current URL. |
| `outboundLinks` | `false` | Send `outbound_link` with the property `host` on a click on a link to another host. |
| `fileDownloads` | `false` | Send `file_download` with the properties `file_path` and `file_ext` on a click on a link to a known file type. |
| `batchSize` | `10` | Hits per request, 1 to 50. |
| `maxValueLength` | `255` | A longer text value is cut to this length, 1 to 1,024. Set it to your project's property value length. |
| `debug` | `false` | Print each dropped hit and each deferred batch to the console. |

**A `batchSize` above your project's batch size is deferred whole.** Lurk stores nothing from it and no number in the dashboard shows it. Your project's batch size is 50 unless you changed it, and it can be set from 1 to 200. If you set it below 10, set `batchSize` to match, and switch `debug` on first when counts look low.

## The relay

The script posts to a route on your own domain. The relay on that route turns the post into the call to Lurk.

```ts
import { createRelay, type RelayConfig } from "@getlurk/web/relay";
```

`createRelay(config)` returns `(request: Request) => Promise<Response>` and works wherever `Request` and `Response` exist. The three adapters below are that handler in the form each framework wants.

| Option | Default | What it does |
| --- | --- | --- |
| `projectKey` | none | Required. From your server's environment. |
| `ipHeader` | none | Required. The header your edge sets to the visitor's address. No default and no fallback. |
| `forwardedHops` | none | Required, a whole number of at least 1, when `ipHeader` is `x-forwarded-for`: how many proxies you run. The address is counted from the right. |
| `countryHeader` | none | For example `cf-ipcountry`. Without it the country is unknown. |
| `mode` | `"count"` | `"count"` or `"full"`, or a function from the country to `"count"`, `"full"` or `"off"`. `"off"` sends nothing. Only `"full"` keeps a visitor id, and only for a page that called `lurk.consent(true)` (see "Privacy"). Switch identified analytics on in Lurk before you set `"full"`: until then Lurk defers the hits of every visitor who consented, and they are not counted. |
| `cookieDomain` | your host | Mode `"full"` only: a parent domain for the cookie `lurk_vid`, such as `shop.example`, so that `www.shop.example` and `app.shop.example` share it (your sign-in may run on another subdomain). Without it the cookie is for the exact host the relay answers on. A page outside it gets no visitor id, and `onError` says `cookie_domain`. It must be a domain you own, never a public suffix such as `co.uk` or `github.io`: the browser refuses a cookie for a public suffix, so every request makes a new id and one visitor counts many times. |
| `sites` | all | If set, only these site ids are forwarded; any other is refused with 403. |
| `allowedOrigins` | none | Your site's public origins, for example `["https://shop.example"]`. Needed when a proxy rewrites `Host`. |
| `apiUrl` | `https://api.getlurk.com` | Must be `https`; `http` only to `localhost`, `127.0.0.1` or `[::1]`, for a Lurk on the same machine. |
| `timeoutMs` | `3000` | How long to wait for Lurk. |
| `onError` | none | Called with a `code` and sometimes a `status` for your own logs. It never holds the key, a request body or Lurk's error text. |

`createRelay` throws at startup, not per request, when `projectKey` or `ipHeader` is missing, when `projectKey` holds a space or a control character (a trailing newline from an env file), when `ipHeader` is `x-forwarded-for` without `forwardedHops`, when an `allowedOrigins` entry is not a bare origin, when `apiUrl` is not `https` or has a query, fragment, user or password, when `timeoutMs` is not positive, and when `cookieDomain` is not a domain of two labels or more.

### Next.js

The route's folder holds the endpoint. In `app/api/lurk/[...lurk]/route.ts`:

```ts
import { lurkRoute } from "@getlurk/web/next";

export const { GET, POST } = lurkRoute({
  projectKey: process.env.LURK_KEY ?? "",
  ipHeader: "x-forwarded-for",
  forwardedHops: 1,
});
```

### Express

Mount it **before** any body parser such as `express.json()`: the relay reads the raw body itself to hold it to its size limit. A body something else already read is answered 502 and reported as `body_consumed`.

```ts
import express from "express";
import { lurkMiddleware } from "@getlurk/web/express";

const app = express();
app.use(
  "/api/lurk",
  lurkMiddleware({
    projectKey: process.env.LURK_KEY ?? "",
    ipHeader: "x-forwarded-for",
    forwardedHops: 1,
  }),
);
app.use(express.json());
```

### Cloudflare Workers

```ts
import { type RelayHandler } from "@getlurk/web/relay";
import { lurkHandler } from "@getlurk/web/workers";

interface Env {
  LURK_KEY: string;
}

let relay: RelayHandler | undefined;

export default {
  fetch(request: Request, env: Env): Promise<Response> | Response {
    if (!new URL(request.url).pathname.startsWith("/api/lurk/"))
      return new Response("Not found", { status: 404 });
    relay ??= lurkHandler({
      projectKey: env.LURK_KEY,
      ipHeader: "cf-connecting-ip",
      countryHeader: "cf-ipcountry",
    });
    return relay(request);
  },
};
```

### Choose `ipHeader` with care

The relay takes the visitor's address only from the header you name, and answers 400 without calling Lurk when it is missing or is not an address. It never falls back to another header or to the socket address. A header a visitor can set themselves, or a wrong `forwardedHops`, lets a visitor fake addresses, and the relay cannot tell.

- Behind Cloudflare, `cf-connecting-ip` is set by Cloudflare, and `cf-ipcountry` carries the country.
- On Vercel, `x-real-ip` is set by Vercel to the visitor's address and replaces any value a visitor sends, and `x-vercel-ip-country` carries the country. Use `ipHeader: "x-real-ip"` and `countryHeader: "x-vercel-ip-country"`. Vercel also replaces `x-forwarded-for`, so the Next.js example above, with `forwardedHops: 1`, is right there as well. This assumes Vercel is the first hop: with your own proxy in front of Vercel (or Vercel's Trusted Proxy feature), use the header your outermost trusted proxy sets.
- Behind a reverse proxy you run, use the header that proxy sets and overwrites. With `x-forwarded-for`, give `forwardedHops`: the relay counts that many entries from the right, so addresses a visitor wrote on the left are never read.
- For any other host, use the header its documentation names as set by the platform and not by the visitor.

### Identify after sign-in

On your server, pass the relay's configuration and the user identifier from your authenticated session to `identify`:

```ts
import { identify } from "@getlurk/web/relay";

const result = await identify(config, {
  siteId: "wst_…",
  user: signedInUser.id,
  cookieHeader: request.headers.get("cookie"),
});
```

For Express, use `req.headers.cookie ?? null` for `cookieHeader`; Next.js and Workers use the standard request header above.
Use the same user identifier you send with events. Keep the project key and this call on your server, and take the user from
its signed-in session. A user Lurk has not seen yet is refused: send an event for them first.

The result's `status` is `identified` (with `linked` and `shared`), `skipped` (with a reason), `refused` (with the API error
code), or `failed`. A missing, malformed, oversized or repeated `lurk_vid` cookie returns `skipped/no_visitor`, including
identical duplicates or duplicates across Cookie headers; it never creates an ID or sets a cookie. A site outside `sites`
returns `skipped/site_not_allowed`. Non-string identity fields return `failed`. The helper captures the input and configuration
once before hashing, so changes to your objects cannot change the validated identity or request. A temporary network failure,
timeout or server error gets one retry with the same idempotency key; a client refusal is final. With the default timeout,
the two attempts and retry delay wait at most eight seconds in total, plus local processing. Failures return a result and
never throw or log, so they can be handled without failing sign-in. The identified tier stays off by default and needs Lurk staff's allowance and your project's switch before it can link a visitor.

### What the relay does with a request

The relay matches a request by the end of its path, so mount it only under your own endpoint: any path ending in `/script.js`, `/auto.js` or `/collect` is handled, and any other path is 404.

1. `GET .../script.js` serves the script file and `GET .../auto.js` the automatic events' file, of the version the relay was built with, with `Cache-Control: no-cache` and an `ETag` (304 on a match). Any other method on them is 405 (`HEAD` included), and so is any method but `POST` on `.../collect`. Run from source (inside this repository's workspace) nothing is built, and both files answer 404: copy the files instead (below).
2. The `Origin` header must be present and must be your site: one of `allowedOrigins`, or, without it, the origin's host must equal the request's `Host`. `X-Forwarded-Host` is never read. Otherwise 403. No CORS header is ever sent.
3. `Sec-GPC: 1` or `DNT: 1`: answered 204, and nothing is sent to Lurk, not even the address.
4. A body over 48 KiB: 413, from `Content-Length` and again while reading.
5. The body must be exactly the script's shape, or 400. A site id not in `sites`: 403.
6. A `mode` of `"off"`: 204.
7. A request with no `User-Agent`, or with a missing or invalid address header: 400.
8. In mode `"full"`, for a body that says the page consented: the visitor id from the cookie `lurk_vid`, or a new random one. Otherwise no id, and consent is sent as not given.
9. The call to Lurk, with your key in `Authorization`, and the timeout. A new visitor id is stored in the cookie only when Lurk kept a hit of the body: with identified analytics off, Lurk defers the body and no cookie is set.

Only the script's fields are forwarded. Cookies, every other header and the query string are stripped; the relay reads its own cookie `lurk_vid` and sends its value as the visitor id, a body with an unknown field is refused (step 5), and the referrer is cut to its origin again. The relay never logs.

| Lurk answered | The browser gets | The script then |
| --- | --- | --- |
| 200 | 200 and the counts: `accepted`, `duplicates`, `rejected`, `deferred`, `ignored`, `context` | Goes on, or goes quiet when deferred |
| A refused body (`validation_failed`) | 400, no body | Drops the batch |
| Too many requests | 429, with `Retry-After` when Lurk sent one, no body | Retries |
| Unavailable, a timeout, a network error | 503, no body | Retries |
| Anything else, or a 200 it cannot read | 502, no body | Stops for the page load |

No error text from Lurk is passed on, and the key is never put in a response, a log line or `onError`. A site that is switched off, an origin the site does not allow and a bot are not errors: Lurk answers 200 without `ready`, and the script goes quiet.

## Your own copy of the files

If you do not use the relay's `script.js` (a static site, or a relay run from source), copy the built files into your own static files. **Copy both `lurk.js` and `auto.js`** from the package's `dist`, and serve them from the same folder.

- The tag file loads `auto.js` itself, from the folder it was loaded from, when `data-outbound-links` or `data-file-downloads` is set. A copy of `lurk.js` alone then counts page views and custom events but never the two automatic events.
- A tag's `integrity` attribute covers only the file it is on. It does not cover `auto.js`, which the tag file adds afterwards (only with hosted collection does the script add `auto.js` with its hash).
- A content security policy that allows scripts by nonce alone, without `'strict-dynamic'`, blocks `auto.js`, because it is added without one. Allow your own origin (`script-src 'self'`), add `'strict-dynamic'` (see "Content security policy"), or leave the automatic events off.
- Copy the built files; do not link them from another host. The script needs no third-party host.

## The default tracking plan

A site only stores a hit whose name it has declared, with only the properties it has declared. A site created through Lurk starts with this plan:

| Hit name | Sent by | Properties it carries |
| --- | --- | --- |
| `page_view` | `init`, route changes and `lurk.page` | none |
| `outbound_link` | `outboundLinks` | `host` |
| `file_download` | `fileDownloads` | `file_path`, `file_ext` |

All three properties are text. The three properties are declared only when they fit within the project's properties per site; when they do not, the site is still created without them. A site made before the default plan, or one whose tracking plan was edited (an update saves the plan exactly as sent), may lack any of these.

- **A hit with a property the site did not declare, or a value of another type than declared, is rejected whole.** An `outbound_link` is lost when `host` is not declared, a `file_download` when `file_path` or `file_ext` is not. The script cannot know and sends it, so declare the properties before you switch an automatic event on.
- A hit name the site did not declare is counted under "unknown hit names" and nothing is stored. It uses no quota and no daily cap.
- A custom event needs its own name and properties declared in the site's tracking plan.

## What is sent

Per hit: an id made on the page and reused on every retry, the browser's time, the name, the path (no query, no fragment, cut at 2,048 characters), and properties. On the first page view of a page load only: the referrer's origin (and only when it is another origin), `utm_source`, `utm_medium`, `utm_campaign`, and any of nine click id kinds (`gclid`, `dclid`, `gbraid`, `wbraid`, `msclkid`, `fbclid`, `ttclid`, `li_fat_id`, `twclid`). Lurk never stores a click id itself: it keeps only a keyed digest with the visit for a while, to tell visits apart, and counts a visit that has one as paid traffic. A value Lurk would refuse (a `utm_*` over 255 characters, a click id over 1,024) is left out, not cut. Also per body: whether the browser reports `navigator.webdriver` and whether its user agent says `HeadlessChrome`, and `consent: true` when the page called `lurk.consent(true)`. Nothing else leaves the page: no title, no screen size, no query string. The browser sends your site's cookies with the request, as with any request to your own domain; the relay reads only `lurk_vid` and forwards none.

The relay adds the visitor's address, user agent and country, the page's origin, the mode, whether consent was given, the visitor id in mode `"full"` after consent, and the project key.

The script drops a hit that Lurk would refuse whole (each is printed with `debug`): a name that is not a lowercase letter followed by lowercase letters, digits or underscores, or is over 64 characters; more than 20 properties; a number that is not finite; a path that starts with `//` or holds a backslash, whitespace or a control character. It cuts a text value to `maxValueLength` and keeps the hit.

## How hits are sent, and what you can lose

- The first request of a page load holds one hit and is read by the script. When Lurk answers that the visit is ready, later hits go out in batches that name it.
- One request at a time. A batch goes out when `batchSize` hits wait, 5 seconds after the first one waited, or when the page is hidden.
- When the page is hidden or closed, waiting hits go out with `sendBeacon`, falling back to `fetch` with `keepalive`. Nobody reads that answer.
- A batch never crosses midnight UTC. The first request after it again holds one hit.
- To a relay, a request that gets no answer, 429 or 503 is sent again after 1, 5 and 30 seconds, at most 3 times (up to 60 seconds when the relay sends `Retry-After`), with the same hit ids, so a stored hit is counted once. Then it is dropped.
- If the first hit is not answered `ready` (the site is off, the origin is not allowed, a bot, `page_view` not declared), the script stays quiet until the next page load. If a later batch is deferred, it starts a new visit with the oldest waiting hit and halves its batch size for the rest of the page load. After 4 deferred batches in one page load it goes quiet.

Limits of the script:

| What | Limit |
| --- | --- |
| Hits waiting in memory | 100; beyond that the oldest are dropped |
| A request body | 32 KiB |
| Beacons and keepalive requests together | 64 KiB, the browser's budget |
| The relay's request body | 48 KiB |
| The hosted collector's request body | 48 KiB |
| The script file, gzipped | 3.5 KB |

**Counts are a lower bound.** A beacon's answer cannot be read, and the browser lets beacons and keepalive requests together hold only 64 KiB. Hits held back by that budget go out on the next 5-second timer once the counted bytes expire, so hits still held back when the page closes are lost. Nothing is written to storage, so a hit never outlives its page. The browser's own clock sets `occurred_at`: a clock more than 12 hours slow or 5 minutes fast loses its hits.

One project key is limited to 600 `web.collect` requests a minute (1,200 for the project), counted in each API process, and every page load is at least one request. A busy site can reach it, and hits are then dropped after the retries.

## Privacy

- **GPC and DNT.** When the browser sends Global Privacy Control or Do Not Track (`1`), `init` only deletes the cookie `lurk_vid` if there is one: no listener, no request, nothing stored. The relay checks the `Sec-GPC` and `DNT` headers again and sends nothing to Lurk.
- **Opt-out.** `lurk.optout()` deletes the cookie `lurk_vid`, drops waiting hits and sends nothing more, on this and every later page load, with no retry of a body that failed. A request already on the wire cannot be recalled.
- **What is stored on the device.** Without consent, only the visitor's own opt-out: `localStorage` key `lurk_optout` with the value `1`. If storage is blocked, the opt-out holds for the page load. No cookie, no visitor id, no session id. After consent, one cookie, `lurk_vid`. If you keep a refusal on the device, describe that storage in your privacy notice separately from analytics storage, and name the key `lurk_optout`.
- **`lurk.consent(given)`.** After `lurk.consent(true)` your relay creates a visitor id, if identified analytics is on and the relay runs in mode `full`. It keeps it in one cookie, `lurk_vid`: path `/`, your host (or `cookieDomain`), at most 13 months from when it was set, readable by the page so the script can delete it. `lurk.consent(false)`, `lurk.reset()`, `lurk.optout()`, Global Privacy Control and Do Not Track delete it, whatever domain the relay set it on. A request the page made while consenting and sends again after one of them no longer says consent, so no new cookie is set; a cookie set by the answer to a request already on the wire is deleted when that answer arrives. Ask for consent before you call `lurk.consent(true)`; call it on every page load where the visitor has consented.
- **Bots.** The script only reports `webdriver` and `headless`. Lurk decides what is a bot.

## Fixed security rules

No remote config, no third-party loads. The collector's answer may only reduce sending (off/count mode and retry timing); it cannot change endpoints, load code, add listeners or read the DOM. The only file the tag adds is `auto.js` beside itself. There is no remote kill flag: if you bundle or copy a bad version, you must update your own build.

## Content security policy

The script needs no third-party host. With the script and the relay on your own domain:

```text
script-src 'self'; connect-src 'self'
```

If you start it with inline code instead of the `data-` attributes, that inline script needs your nonce or hash. The script adds no inline script, no style, no image and no frame. Its one added element is the `auto.js` tag, described above.

**With `'strict-dynamic'`.** A policy that uses a nonce and `'strict-dynamic'` makes the browser ignore `'self'` and every host in `script-src`. Then the script tag itself needs your nonce, and `auto.js`, which the script adds, is trusted because the tag that added it was. A tag without the nonce does not load at all. The relay serves the script with no nonce in it, so a page that sets one adds it to the tag it renders.

**Trusted Types.** With `require-trusted-types-for 'script'`, automatic events use the named `lurk-web` policy. If your CSP lists allowed policy names, include `trusted-types lurk-web`. Its URL factory accepts only the exact `auto.js` URL computed beside this tag; no default policy is needed. A page that forbids the policy must leave automatic events off.

## Help

When counts are missing, switch `debug` on, check that `page_view` and every event's properties are declared, check `batchSize` against your project, and check that the relay's `ipHeader` is the header your host sets.

Apache-2.0.
