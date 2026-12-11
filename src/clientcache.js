"use strict";

// Optional word-sync rescue. The Spicy Lyrics extension keeps the payloads it
// has rendered in the page's Cache API for seven days. When the API itself now
// answers with line-level data for a track the extension is still showing
// word-by-word, the cached payload has the timings the API no longer returns.
//
// Read-only: one Runtime.evaluate against an already-open devtools port, no
// writes, no clicks. Disable with SLB_CLIENT_CACHE=0.

const { findSpotifyPage, DEFAULT_PORTS, evaluateOnPage } = require("./cdp");
const { normalize } = require("./lyrics");
const debug = require("./debug");

const STORE_NAME = "SpicyLyrics_LyricsStore_g1";
const PROBE_TTL_MS = 15000;

let probe = { at: 0, page: null };

function enabled() {
  const value = String(process.env.SLB_CLIENT_CACHE || "").toLowerCase();
  return value !== "0" && value !== "false" && value !== "off";
}

async function clientPage() {
  if (Date.now() - probe.at < PROBE_TTL_MS) return probe.page;
  const target = await findSpotifyPage(DEFAULT_PORTS, 800);
  probe = { at: Date.now(), page: target ? target.page : null };
  return probe.page;
}

function cacheExpression(trackId) {
  return `(async () => {
    try {
      const cache = await caches.open(${JSON.stringify(STORE_NAME)});
      const keys = await cache.keys();
      const hit = keys.find((key) => key.url.endsWith("/" + ${JSON.stringify(trackId)}));
      if (!hit) return null;
      const wrapped = await (await cache.match(hit)).json();
      if (!wrapped || !wrapped.Content) return null;
      if (typeof wrapped.ExpiresAt === "number" && wrapped.ExpiresAt < Date.now()) return null;
      return wrapped.Content;
    } catch (error) {
      return null;
    }
  })()`;
}

// Returns { content, normalized } when the extension has a playable cached
// payload for this track, otherwise null. Only word-level entries are worth a
// rescue: a cached line payload adds nothing over what the API just said.
async function fetchClientCachedLyrics(trackId) {
  if (!trackId || !enabled()) return null;
  const page = await clientPage();
  if (!page) return null;

  let content;
  try {
    content = await evaluateOnPage(page, cacheExpression(trackId), { timeoutMs: 10000 });
  } catch {
    content = null;
  }
  if (!content || typeof content !== "object") return null;
  if (content.Type !== "Syllable") return null;

  let normalized;
  try {
    normalized = normalize(content, { trackId });
  } catch (error) {
    debug.log("clientcache", "cached payload did not normalize", error.message);
    return null;
  }
  if (!normalized.wordCount) return null;

  debug.log("clientcache", "using extension cache", {
    trackId,
    source: normalized.source,
    lines: normalized.lineCount,
    words: normalized.wordCount,
  });
  return { content, normalized };
}

module.exports = {
  STORE_NAME,
  fetchClientCachedLyrics,
};
