"use strict";

// The extension's Cache API holds payloads the API served earlier. Compare the
// cached source (spl = community word sync) with what a fresh API request gets
// for the same tracks: is the API still serving spl at all?
const { evaluate } = require("../src/cdp");
const { config } = require("../src/config");
const { getToken } = require("../src/spotify");
const { httpJson } = require("../src/http");
const { spicyHeaders } = require("../src/spicy");
const { unpackPacked } = require("../src/objpack");

const READ = `(async () => {
  const cache = await caches.open("SpicyLyrics_LyricsStore_g1");
  const keys = await cache.keys();
  const out = [];
  for (const key of keys) {
    try {
      const res = await cache.match(key);
      const wrapped = await res.json();
      const content = wrapped.Content || {};
      const lines = content.Content || content.Lines || [];
      out.push({
        id: key.url.split("/").pop(),
        expiresAt: wrapped.ExpiresAt,
        type: content.Type,
        source: content.source,
        lines: lines.length,
        withLead: lines.filter((l) => l.Lead && Array.isArray(l.Lead.Syllables) && l.Lead.Syllables.length).length,
      });
    } catch {}
  }
  return out;
})()`;

async function fresh(token, id) {
  const cfg = config();
  const res = await httpJson("https://api.spicylyrics.org/query", {
    method: "POST",
    headers: spicyHeaders(cfg, token),
    body: JSON.stringify({
      queries: [{ operation: "lyrics", variables: { id, auth: "SpicyLyrics-WebAuth" } }],
      client: { version: cfg.spicy_version },
    }),
    timeoutMs: 20000,
  });
  const job = res.json && (res.json.queries || []).find((q) => q.operationId === "0");
  const result = job && job.result;
  if (!result || !result.data) return { http: res.status, status: result && result.httpStatus };
  try {
    const d = unpackPacked(result.data);
    const content = d.Content || d.Lines || [];
    return {
      status: result.httpStatus,
      type: d.Type,
      source: d.source,
      lines: content.length,
      withLead: content.filter((l) => l.Lead && Array.isArray(l.Lead.Syllables) && l.Lead.Syllables.length).length,
    };
  } catch (error) {
    return { status: result.httpStatus, unpack: error.message };
  }
}

(async () => {
  const entries = await evaluate(READ, { timeoutMs: 30000 });
  const spl = entries.filter((e) => e.source === "spl");
  console.log(`cached ${entries.length}, spl ${spl.length}, syllable ${entries.filter((e) => e.type === "Syllable").length}`);
  const newest = spl.sort((a, b) => b.expiresAt - a.expiresAt).slice(0, 6);
  for (const e of newest) {
    console.log("cache", e.id, e.type, e.source, `${e.lines} lines`, `${e.withLead} lead`);
  }
  const token = await getToken();
  for (const e of newest.slice(0, 4)) {
    console.log("fresh", e.id, JSON.stringify(await fresh(token, e.id)));
  }
})().catch((error) => console.error("FAIL", error.message));
