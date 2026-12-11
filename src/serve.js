"use strict";

// Standalone HTTP surface. Useful for scripts, players, or anything that wants
// word-synced lyrics as JSON instead of a rendered HUD.

const http = require("node:http");
const { URL } = require("node:url");
const { config } = require("./config");
const { searchTracks, parseTrackId, tokenIsFresh } = require("./spotify");
const { resolveLyrics } = require("./library");
const { toLrc } = require("./lyrics");
const debug = require("./debug");

const bundleCache = new Map();
const BUNDLE_CACHE_MAX = 64;
let lastLyrics = null;

function corsHeaders() {
  return {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Cache-Control": "no-store",
  };
}

function sendJson(res, status, value) {
  const body = JSON.stringify(value);
  res.writeHead(status, { ...corsHeaders(), "Content-Type": "application/json; charset=utf-8", "Content-Length": Buffer.byteLength(body) });
  res.end(body);
}

function sendText(res, status, value) {
  res.writeHead(status, { ...corsHeaders(), "Content-Type": "text/plain; charset=utf-8", "Content-Length": Buffer.byteLength(value) });
  res.end(value);
}

function bundleKey(params) {
  if (params.id) return `id:${params.id}`;
  return `meta:${params.title}|${params.artist}|${params.album}|${params.durationMs}`;
}

async function bundleFor(params, { force = false } = {}) {
  const key = bundleKey(params);
  if (!force) {
    const cached = bundleCache.get(key);
    if (cached) return cached;
  }
  const bundle = await resolveLyrics({ ...params, force });
  if (bundleCache.size >= BUNDLE_CACHE_MAX) bundleCache.clear();
  bundleCache.set(key, bundle);
  return bundle;
}

function describeLabel(params, bundle) {
  const track = bundle.track;
  const title = params.title || (track && track.name) || bundle.normalized.trackId || "?";
  const artist = params.artist || (track && (track.artists || []).join(", ")) || "";
  return artist ? `'${title}' - '${artist}'` : `'${title}'`;
}

function logLyrics(pathname, params, bundle) {
  const normalized = bundle.normalized;
  const detail = bundle.provider === "spicy"
    ? `spicy${bundle.source ? ` (${bundle.source})` : ""}${bundle.clientCache ? " client-cache" : ""}`
    : "lrclib";
  const when = new Date().toISOString().slice(11, 19);
  console.log(`[${when}] ${pathname} ${describeLabel(params, bundle)} -> ${detail} ${normalized.lineCount} lines / ${normalized.wordCount} words`);
  lastLyrics = {
    at: Date.now(),
    path: pathname,
    id: bundle.id,
    title: params.title || (bundle.track && bundle.track.name) || null,
    artist: params.artist || (bundle.track && (bundle.track.artists || []).join(", ")) || null,
    provider: bundle.provider,
    source: bundle.source,
    client_cache: Boolean(bundle.clientCache),
    lines: normalized.lineCount,
    words: normalized.wordCount,
    spicy_error: bundle.spicyError,
  };
}

// lrclib-derived payloads are packed only after this point; keep the bare
// metadata separate from the packed envelope the client consumes.
function packEnvelope(bundle) {
  return {
    id: bundle.id,
    status: 200,
    provider: bundle.provider,
    source: bundle.source,
    client_cache: Boolean(bundle.clientCache),
    format: bundle.format,
    lineCount: bundle.normalized.lineCount,
    wordCount: bundle.normalized.wordCount,
    data: bundle.data,
  };
}

async function route(req, res) {
  if (req.method === "OPTIONS") {
    res.writeHead(204, corsHeaders());
    res.end();
    return;
  }
  const url = new URL(req.url, "http://127.0.0.1");
  const cfg = config();
  debug.log("serve", `${req.method} ${url.pathname}`, url.search || undefined);

  if (url.pathname === "/health") {
    sendJson(res, 200, {
      ok: true,
      sp_dc: Boolean(cfg.sp_dc),
      token_fresh: tokenIsFresh(cfg),
      token_is_anonymous: Boolean(cfg.token_is_anonymous),
      token_expires_at: cfg.token_expires_at || 0,
      spicy_version: cfg.spicy_version,
      debug: debug.enabled(),
      last: lastLyrics,
    });
    return;
  }

  if (url.pathname === "/search") {
    const query = url.searchParams.get("q") || "";
    if (!query) {
      sendJson(res, 400, { error: "missing q" });
      return;
    }
    const limit = Math.max(1, Math.min(30, Number(url.searchParams.get("limit")) || 10));
    const tracks = await searchTracks(query, { limit });
    sendJson(res, 200, { query, tracks });
    return;
  }

  if (url.pathname === "/lyrics" || url.pathname === "/lrc" || url.pathname === "/raw" || url.pathname === "/pack") {
    const params = {
      id: parseTrackId(url.searchParams.get("id") || ""),
      title: url.searchParams.get("title") || "",
      artist: url.searchParams.get("artist") || "",
      album: url.searchParams.get("album") || "",
      durationMs: Number(url.searchParams.get("durationMs")) || 0,
    };
    if (!params.id && !params.title) {
      sendJson(res, 400, { error: "missing id or title" });
      return;
    }

    let bundle;
    try {
      bundle = await bundleFor(params, { force: url.searchParams.get("force") === "1" });
    } catch (error) {
      const when = new Date().toISOString().slice(11, 19);
      console.log(`[${when}] ${url.pathname} '${params.title || params.id || "?"}' -> none (${error.message})`);
      lastLyrics = {
        at: Date.now(),
        path: url.pathname,
        id: params.id || null,
        title: params.title || null,
        artist: params.artist || null,
        provider: "none",
        source: null,
        client_cache: false,
        lines: 0,
        words: 0,
        spicy_error: error.spicyError || error.message,
      };
      sendJson(res, 404, {
        status: 404,
        provider: "none",
        error: error.message,
        spicyError: error.spicyError || null,
      });
      return;
    }

    logLyrics(url.pathname, params, bundle);
    const normalized = bundle.normalized;
    if (!normalized.trackId) normalized.trackId = bundle.id || null;

    if (url.pathname === "/raw" || url.pathname === "/pack") {
      sendJson(res, 200, packEnvelope(bundle));
      return;
    }
    if (url.pathname === "/lrc") {
      const header = `[re:SLB provider=${bundle.provider}${bundle.source ? ` source=${bundle.source}` : ""}]`;
      sendText(res, 200, `${header}\n${toLrc(normalized)}`);
      return;
    }
    sendJson(res, 200, normalized);
    return;
  }

  sendJson(res, 404, { error: "not found" });
}

function runServe({ port = 8788 } = {}) {
  // A bad client or a closed socket must never take the lyrics server down;
  // the game polls this process while tracks change and aborts requests.
  process.on("unhandledRejection", (error) => {
    console.error("slb: unhandled rejection:", error && error.message ? error.message : error);
  });
  const server = http.createServer((req, res) => {
    route(req, res).catch((error) => {
      if (res.headersSent || res.writableEnded) {
        try {
          res.end();
        } catch {
          // Socket already gone.
        }
        console.error("slb: late error:", error.message);
        return;
      }
      try {
        sendJson(res, 502, { error: error.message });
      } catch {
        // Client vanished between the throw and the answer.
      }
    });
  });
  server.on("clientError", (error, socket) => {
    console.error("slb: client error:", error.message);
    try {
      socket.destroy();
    } catch {
      // Nothing to do.
    }
  });
  server.listen(port, "127.0.0.1", () => {
    console.log(`SLB serving http://127.0.0.1:${port}${debug.enabled() ? " (debug log on stderr)" : ""}`);
    console.log(`  /health`);
    console.log(`  /search?q=...`);
    console.log(`  /lyrics?id=...  (normalized word timings, provider=spicy|lrclib)`);
    console.log(`  /lrc?id=...     (enhanced LRC + [re:SLB provider=...])`);
    console.log(`  /pack?title=&artist=&durationMs=  (Spicy envelope for SLObjPack decoders)`);
    console.log(`  /raw?id=...     (packed payload)`);
  });
  return server;
}

module.exports = { runServe };
