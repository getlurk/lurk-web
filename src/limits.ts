/**
 * Every number the script works with, in one place. This package is public and
 * depends on none of Lurk's own code, so the numbers are literals. Each line names the Lurk limit it mirrors, and a test in Lurk's own
 * repository fails when one differs from it. The first group mirrors what Lurk enforces on a hit; the second is the script's own.
 *
 * Named exports, imported as `import * as LIMITS`: the bundler writes each number into the code that uses it and drops the ones nothing
 * uses, which an object's properties are not (this saved about 160 bytes of the script's budget, then 3,072 bytes).
 * Add a number as one more `export const`; Lurk's test compares the whole module with Lurk's limits.
 */

/** `WEB_REPORT_LIMITS.hitNameMaxLength`: the longest hit name or property name. */
export const nameLength = 64;
/** `WEB_SETTING_DEFAULT_VALUES.propertyValueLength`: the default of `maxValueLength`. */
export const valueLength = 255;
/** `WEB_SETTING_LIMITS.propertyValueLengthMax`: the most `maxValueLength` may be. */
export const valueLengthMax = 1_024;
/** `WEB_REPORT_LIMITS.dimensionTextMaxLength`: the longest `utm_*` value. */
export const utmLength = 255;
/** `WEB_REPORT_LIMITS.pathMaxLength`: the longest path. */
export const pathLength = 2_048;
/** `WEB_SITE_LIMITS.originMaxLength`: the longest referrer (only its origin is sent). */
export const referrerLength = 2_048;
/** `WEB_SETTING_LIMITS.propertiesPerSiteMax`: the most properties one hit may carry. */
export const properties = 20;
/** `WEB_SETTING_DEFAULT_VALUES.batchSize`: the most `batchSize` may be. */
export const batchSizeMax = 50;

/** `WEB_SCRIPT_LIMITS.batchSizeDefault`. */
export const batchSize = 10;
/** `WEB_SCRIPT_LIMITS.queuedHitsMax`. */
export const queued = 100;
/** `WEB_SCRIPT_LIMITS.requestBodyBytesMax`. */
export const bodyBytes = 32_768;
/** `WEB_SCRIPT_LIMITS.flushDelaySeconds`. */
export const flushSeconds = 5;
/** `WEB_SCRIPT_LIMITS.retriesMax`. */
export const retries = 3;
/** `WEB_SCRIPT_LIMITS.retryFirstDelaySeconds`, `retrySecondDelaySeconds`, `retryThirdDelaySeconds`. */
export const retrySeconds = [1, 5, 30] as const;
/** `WEB_SCRIPT_LIMITS.retryAfterSecondsMax`. */
export const retryAfterSeconds = 60;
/** `WEB_SCRIPT_LIMITS.hostedUnreadableRetriesMax`: retries when hosted collection cannot read an answer. */
export const hostedUnreadableRetries = 1;
/** `WEB_SCRIPT_LIMITS.hostedUnreadableRetryDelaySeconds`. */
export const hostedUnreadableSeconds = 5;
/** `WEB_SCRIPT_LIMITS.hostedUnreadableBodiesMax`: consecutive dropped bodies before quiet. */
export const hostedUnreadableBodies = 2;
/** `WEB_SCRIPT_LIMITS.deferredBatchesMax`. */
export const deferrals = 4;
/** `WEB_SCRIPT_LIMITS.keepaliveBytesMax`. */
export const keepaliveBytes = 65_536;
/** `WEB_SCRIPT_LIMITS.scriptGzipBytesMax`. */
export const gzipBytes = 3_584;

/** `WEB_RELAY_LIMITS.requestBodyBytesMax`: the relay helpers' own (`src/relay`); the browser build drops it. */
export const relayBodyBytes = 49_152;
/** `WEB_RELAY_LIMITS.timeoutMsDefault`: the relay helpers' own; the browser build drops it. */
export const relayTimeoutMs = 3_000;
/** `WEB_RELAY_LIMITS.visitorCookieMaxAgeDays`: the life of the cookie `lurk_vid`; the relay helpers' own, the browser build drops it. */
export const relayCookieDays = 393;

/** `WEB_RELAY_LIMITS.identifyRetriesMax`: server-side identify retries; the browser build drops it. */
export const relayIdentifyRetries = 1;
/** `WEB_RELAY_LIMITS.identifyRetryDelaySeconds`: server-side identify delay; the browser build drops it. */
export const relayIdentifyRetrySeconds = 2;

/** `WEB_RELAY_LIMITS.identifyCookieHeaderBytesMax`: ASCII Cookie header inspected by identify only; the browser build drops it. */
export const relayIdentifyCookieHeaderBytes = 8_192;
