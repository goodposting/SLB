"use strict";

// lrclib fallback. SLB's word-synced path is Spicy; when Spicy has nothing for
// a track, lrclib still usually has plain synced (line-level) lyrics. Those are
// returned with provider="lrclib" so callers can tell the two apart.

const crypto = require("node:crypto");
const { readCache, writeCache } = require("./config");
const { httpJson } = require("./http");
const { startsTight, startsCjk } = require("./lyrics");

const API_BASE = process.env.SLB_LRCLIB_API || "https://lrclib.net";
const CACHE_TTL_MS = 12 * 60 * 60 * 1000;

function lrclibHeaders() {
  // lrclib asks clients to identify themselves; a browser UA is not required.
  return {
    "User-Agent": "SLB/1.0 (request-only lyrics client)",
    Accept: "application/json",
  };
}

function parseStamp(minutes, seconds, fraction) {
  let ms = (Number(minutes) * 60 + Number(seconds)) * 1000;
  if (fraction !== undefined && fraction !== null && fraction !== "") {
    ms += Number((fraction + "000").slice(0, 3));
  }
  return ms;
}

function normalizeText(value) {
  return String(value || "")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

// `<00:12.34>hello`-style enhanced LRC, when the entry carries word tags.
function parseEnhancedWords(content) {
  const stamp = /<(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?>/g;
  const pieces = [];
  let match;
  let cursor = 0;
  let pendingStart = null;
  while ((match = stamp.exec(content)) !== null) {
    if (pendingStart !== null) {
      const text = content.slice(cursor, match.index).trim();
      if (text) pieces.push({ text, startMs: pendingStart });
    }
    pendingStart = parseStamp(match[1], match[2], match[3]);
    cursor = stamp.lastIndex;
  }
  if (pendingStart !== null) {
    const text = content.slice(cursor).trim();
    if (text) pieces.push({ text, startMs: pendingStart });
  }
  if (pieces.length === 0) return null;

  let joined = "";
  const words = [];
  for (const piece of pieces) {
    if (joined.length > 0 && !startsTight(piece.text) && !joined.endsWith("'") && !joined.endsWith("-") && !startsCjk(piece.text)) {
      joined += " ";
    }
    words.push({
      text: piece.text,
      startMs: piece.startMs,
      endMs: -1,
      partOfWord: false,
      byteOffset: Buffer.byteLength(joined, "utf8"),
      byteLength: Buffer.byteLength(piece.text, "utf8"),
      charOffset: joined.length,
      charLength: piece.text.length,
    });
    joined += piece.text;
  }
  return { text: joined.replace(/[ \t]+$/, ""), words };
}

function parseLrc(raw) {
  const output = [];
  for (const line of String(raw || "").split(/\r?\n/)) {
    let rest = line;
    const starts = [];
    for (;;) {
      const match = /^\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]/.exec(rest);
      if (!match) break;
      starts.push(parseStamp(match[1], match[2], match[3]));
      rest = rest.slice(match[0].length);
    }
    if (starts.length === 0) continue; // metadata tag such as [ar:...]
    const content = rest.trim();
    if (content.length === 0) continue;
    const enhanced = parseEnhancedWords(content);
    for (const startMs of starts) {
      output.push({
        startMs,
        text: enhanced ? enhanced.text : content,
        words: enhanced ? enhanced.words : [],
      });
    }
  }
  output.sort((a, b) => a.startMs - b.startMs);
  return output;
}

function normalizeLrclib(hit, info = {}) {
  const lines = parseLrc(hit.syncedLyrics || "");
  if (lines.length === 0) throw new Error("lrclib entry has no synced lyrics");

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const next = i + 1 < lines.length ? lines[i + 1] : null;
    line.fillEndMs = next && next.startMs > line.startMs ? next.startMs : line.startMs + Math.max(3000, line.text.length * 70);
    line.endMs = line.fillEndMs;
    line.type = "Vocal";
    line.oppositeAligned = false;
    line.background = [];
    if (line.words.length > 0) {
      for (let k = 0; k < line.words.length; k++) {
        const word = line.words[k];
        const nextWord = k + 1 < line.words.length ? line.words[k + 1] : null;
        word.endMs = nextWord && nextWord.startMs > word.startMs ? nextWord.startMs : line.fillEndMs;
      }
    }
    line.nextLineStartMs = next ? next.startMs : line.endMs;
  }

  const first = lines[0];
  const last = lines[lines.length - 1];
  return {
    trackId: info.trackId || null,
    type: "Line",
    provider: "lrclib",
    source: "lrclib",
    lrclibId: hit.id || null,
    instrumental: Boolean(hit.instrumental),
    songWriters: [],
    startMs: first.startMs,
    endMs: last.endMs,
    lineCount: lines.length,
    wordCount: lines.reduce((sum, line) => sum + line.words.length, 0),
    lines,
  };
}

function scoreHit(hit, wanted) {
  let score = 0;
  const title = normalizeText(hit.trackName);
  const wantedTitle = normalizeText(wanted.title);
  if (wantedTitle && title === wantedTitle) score += 60;
  else if (wantedTitle && title.includes(wantedTitle)) score += 35;
  else if (wantedTitle && wantedTitle.includes(title)) score += 25;

  const artist = normalizeText(hit.artistName);
  const wantedArtist = normalizeText(wanted.artist);
  if (wantedArtist && artist === wantedArtist) score += 30;
  else if (wantedArtist && (artist.includes(wantedArtist) || wantedArtist.includes(artist))) score += 16;

  const wantedDuration = Math.round((Number(wanted.durationMs) || 0) / 1000);
  const duration = Number(hit.duration) || 0;
  if (wantedDuration > 0 && duration > 0) {
    const delta = Math.abs(duration - wantedDuration);
    if (delta <= 2) score += 40;
    else if (delta <= 5) score += 22;
    else if (delta <= 12) score += 8;
    else score -= 10;
  }
  return score;
}

async function tryGet(params) {
  const res = await httpJson(`${API_BASE}/api/get?${params.toString()}`, {
    headers: lrclibHeaders(),
    timeoutMs: 15000,
  });
  if (res.status === 200 && res.json && typeof res.json === "object") return res.json;
  return null;
}

async function fetchLrclib(hint) {
  const wanted = {
    title: String(hint.title || "").trim(),
    artist: String(hint.artist || "").trim(),
    album: String(hint.album || "").trim(),
    durationMs: Number(hint.durationMs) || 0,
  };
  if (!wanted.title) return null;

  const durationSec = Math.round(wanted.durationMs / 1000);
  const cacheKey = "lrclib-" + crypto.createHash("sha1")
    .update(`${wanted.title}|${wanted.artist}|${durationSec}`)
    .digest("hex");
  const cached = readCache(cacheKey, CACHE_TTL_MS);
  if (cached) return cached;

  const base = new URLSearchParams();
  base.set("track_name", wanted.title);
  if (wanted.artist) base.set("artist_name", wanted.artist);
  if (wanted.album) base.set("album_name", wanted.album);
  if (durationSec > 0) base.set("duration", String(durationSec));

  let hit = await tryGet(base).catch(() => null);
  if (!hit && durationSec > 0) {
    // A stale duration is a common 404 cause; retry without it.
    const relaxed = new URLSearchParams(base);
    relaxed.delete("duration");
    hit = await tryGet(relaxed).catch(() => null);
  }
  if (!hit) {
    const params = new URLSearchParams();
    params.set("track_name", wanted.title);
    if (wanted.artist) params.set("artist_name", wanted.artist);
    const res = await httpJson(`${API_BASE}/api/search?${params.toString()}`, {
      headers: lrclibHeaders(),
      timeoutMs: 15000,
    });
    if (res.status === 200 && Array.isArray(res.json)) {
      const candidates = res.json
        .filter((entry) => entry && typeof entry.syncedLyrics === "string" && !entry.instrumental)
        .sort((a, b) => scoreHit(b, wanted) - scoreHit(a, wanted));
      hit = candidates.find((entry) => scoreHit(entry, wanted) > 0) || null;
    }
  }

  if (!hit || hit.instrumental || typeof hit.syncedLyrics !== "string" || hit.syncedLyrics.length === 0) {
    return null;
  }
  writeCache(cacheKey, hit);
  return hit;
}

module.exports = {
  fetchLrclib,
  normalizeLrclib,
  parseLrc,
};
