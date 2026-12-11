"use strict";

// The extension caches lyrics for 7 days in the Cache API, not localStorage.
// Read the entry for the current track: if it is Syllable while the API answers
// Line, the extension is showing an old cached copy, not a live word-synced one.
const { evaluate } = require("../src/cdp");

const TRACK = process.argv[2] || "1JoB7CiIwTpCfM3RxdOcIJ";

const EXPR = `(async () => {
  const cache = await caches.open("SpicyLyrics_LyricsStore_g1");
  const keys = await cache.keys();
  const hit = keys.find((k) => k.url.endsWith("/${TRACK}"));
  if (!hit) return { found: false, keys: keys.length };
  const res = await cache.match(hit);
  const wrapped = await res.json();
  const content = wrapped.Content || {};
  const lines = content.Content || content.Lines || [];
  return {
    found: true,
    keys: keys.length,
    expiresAt: wrapped.ExpiresAt,
    expiresInHours: Math.round((wrapped.ExpiresAt - Date.now()) / 36e5),
    type: content.Type,
    source: content.source,
    lines: lines.length,
    withLead: lines.filter((l) => l.Lead && Array.isArray(l.Lead.Syllables) && l.Lead.Syllables.length).length,
  };
})()`;

(async () => {
  const out = await evaluate(EXPR, { timeoutMs: 8000 });
  console.log(JSON.stringify(out, null, 1));
})().catch((error) => console.error("FAIL", error.message));
