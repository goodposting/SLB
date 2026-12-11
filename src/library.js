"use strict";

// One entry point for "give me lyrics for this track". Spicy is the word-sync
// source; lrclib is the line-level fallback. Both paths return the same bundle
// shape so the HTTP server, CLI, and tests stay in sync.

const { resolveTrack, parseTrackId } = require("./spotify");
const { fetchLyricsPacked } = require("./spicy");
const { fromPacked, toPacked } = require("./lyrics");
const { packObject } = require("./objpack");
const { fetchClientCachedLyrics } = require("./clientcache");
const { fetchLrclib, normalizeLrclib } = require("./lrclib");
const debug = require("./debug");

async function resolveLyrics({ id = "", title = "", artist = "", album = "", durationMs = 0, force = false } = {}) {
  const startedAt = Date.now();
  let trackId = parseTrackId(id || "");
  let track = null;
  let resolveError = null;

  if (!trackId && title) {
    try {
      track = await resolveTrack({
        title,
        artist: artist || "",
        album: album || "",
        durationMs: Number(durationMs) || 0,
      });
      trackId = track ? track.id : null;
    } catch (error) {
      // Spotify search can fail on its own; lrclib only needs the title.
      resolveError = error;
    }
  }
  if (!track && !trackId && !title) throw new Error("Give a track id, a Spotify URL, or a title.");

  let spicyError = null;
  if (trackId) {
    try {
      const entry = await fetchLyricsPacked(trackId, { force });
      let normalized = fromPacked(entry.data, { trackId });
      let clientCache = false;
      let cachedContent = null;

      // The API can answer with a playable but line-only payload for a track the
      // Spicy extension is still displaying word-by-word from its local cache.
      // That cache has the timings the API no longer returns; lift them in.
      if (normalized.wordCount === 0) {
        const cached = await fetchClientCachedLyrics(trackId);
        if (cached) {
          normalized = cached.normalized;
          cachedContent = cached.content;
          normalized.provider = "spicy";
          normalized.client_cache = true;
          clientCache = true;
        }
      }

      normalized.provider = "spicy";
      debug.log("library", clientCache ? "provider=spicy (client cache)" : "provider=spicy", {
        id: trackId,
        source: normalized.source,
        lines: normalized.lineCount,
        words: normalized.wordCount,
        client_cache: clientCache || undefined,
        ms: Date.now() - startedAt,
      });
      return {
        id: trackId,
        track,
        provider: "spicy",
        source: normalized.source || null,
        format: clientCache ? "json" : entry.format,
        data: clientCache ? packObject(cachedContent) : entry.data,
        normalized,
        spicyError: null,
        clientCache,
      };
    } catch (error) {
      spicyError = error;
      debug.log("library", "spicy unavailable, trying lrclib", error.message);
    }

    // The API may have failed outright while the extension still holds a
    // playable word-synced payload for this track.
    const cached = await fetchClientCachedLyrics(trackId);
    if (cached) {
      cached.normalized.provider = "spicy";
      cached.normalized.client_cache = true;
      debug.log("library", "provider=spicy (client cache)", {
        id: trackId,
        source: cached.normalized.source,
        lines: cached.normalized.lineCount,
        words: cached.normalized.wordCount,
        spicy_error: spicyError ? spicyError.message : null,
        ms: Date.now() - startedAt,
      });
      return {
        id: trackId,
        track,
        provider: "spicy",
        source: cached.normalized.source || null,
        format: "json",
        data: packObject(cached.content),
        normalized: cached.normalized,
        spicyError: spicyError ? spicyError.message : null,
        clientCache: true,
      };
    }
  }

  // Spicy has nothing (or the id could not be resolved). lrclib only needs
  // title/artist, so the client still gets synced lines instead of nothing.
  const hint = track
    ? {
      title: track.name,
      artist: (track.artists || []).join(", "),
      album: album || "",
      durationMs: track.durationMs,
    }
    : { title, artist, album, durationMs };
  if (!hint.title) throw spicyError || new Error("No track metadata for lrclib fallback");

  const hit = await fetchLrclib(hint).catch(() => null);
  if (!hit) {
    debug.log("library", "provider=none", {
      title: hint.title,
      spicy: spicyError ? spicyError.message : null,
      ms: Date.now() - startedAt,
    });
    const reasons = [];
    if (spicyError) reasons.push(`spicy: ${spicyError.message}`);
    else if (resolveError) reasons.push(`spotify: ${resolveError.message}`);
    else reasons.push("spicy: no match");
    reasons.push("lrclib: no synced lyrics");
    const error = new Error(reasons.join(" | "));
    error.provider = "none";
    error.spicyError = spicyError ? spicyError.message : (resolveError ? resolveError.message : null);
    throw error;
  }

  const normalized = normalizeLrclib(hit, { trackId });
  debug.log("library", "provider=lrclib", {
    title: hint.title,
    lines: normalized.lineCount,
    words: normalized.wordCount,
    ms: Date.now() - startedAt,
  });
  return {
    id: trackId || null,
    track,
    provider: "lrclib",
    source: "lrclib",
    format: "json",
    data: toPacked(normalized),
    normalized,
    spicyError: spicyError ? spicyError.message : null,
  };
}

module.exports = { resolveLyrics };
