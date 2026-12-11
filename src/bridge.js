"use strict";

// Drop-in replacement for the `sl-bridge.js` Spicetify extension.
// Polls the DDNet client's in-process bridge (/want), resolves the track,
// fetches word-synced lyrics and posts the packed payload back (/lyrics).

const { resolveTrack, parseTrackId } = require("./spotify");
const { resolveLyrics } = require("./library");

const DEFAULT_PORT = 8787;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function getWant(port, timeoutMs = 1800) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(`http://127.0.0.1:${port}/want`, { signal: controller.signal });
    if (!response.ok) return null;
    return await response.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function postLyrics(port, body) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const response = await fetch(`http://127.0.0.1:${port}/lyrics`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    return response.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

async function answerWant(want, { port, log }) {
  if (!want || !want.id) return false;
  const label = `#${want.id} "${want.title || "?"}" - "${want.artist || "?"}" (${want.durationMs || 0}ms)`;
  log(`want ${label}`);

  try {
    let trackId = parseTrackId(want.id);
    let track = null;
    if (!trackId) {
      track = await resolveTrack({
        title: want.title || "",
        artist: want.artist || "",
        album: want.album || "",
        durationMs: Number(want.durationMs) || 0,
      });
      if (!track) throw new Error("no search match");
      trackId = track.id;
      log(`resolved ${trackId} "${track.name}" - ${track.artists.join(", ")}`);
    }
    const bundle = await resolveLyrics({
      id: trackId,
      title: want.title || (track && track.name) || "",
      artist: want.artist || (track && track.artists.join(", ")) || "",
      album: want.album || (track && track.album) || "",
      durationMs: Number(want.durationMs) || (track && track.durationMs) || 0,
    });
    const sent = await postLyrics(port, {
      id: want.id,
      status: 200,
      provider: bundle.provider,
      source: bundle.source,
      client_cache: Boolean(bundle.clientCache),
      data: bundle.data,
      track: {
        id: trackId,
        title: want.title || (track && track.name) || "",
        artist: want.artist || (track && track.artists.join(", ")) || "",
        album: want.album || "",
        durationMs: Number(want.durationMs) || (track && track.durationMs) || 0,
      },
    });
    log(sent ? `delivered ${trackId}` : `post failed for ${trackId}`);
    return true;
  } catch (error) {
    log(`failed ${label}: ${error.message}`);
    await postLyrics(port, { id: want.id, status: 0 });
    return true;
  }
}

async function runBridge({ port = DEFAULT_PORT, once = false, verbose = true, intervalMs = 800 } = {}) {
  const log = (line) => {
    if (verbose) console.log(`[${new Date().toISOString().slice(11, 19)}] ${line}`);
  };
  const handled = new Map();
  let answered = 0;
  let lastId = 0;

  log(`bridge polling 127.0.0.1:${port}/want`);
  for (;;) {
    const now = Date.now();
    for (const [key, at] of handled) {
      if (now - at > 10 * 60 * 1000) handled.delete(key);
    }

    const want = await getWant(port);
    // A restarted game starts its request ids over; keep history per id, not
    // per id+track, then bump generation so an identical replay still answers.
    if (want && want.id > 0) {
      if (want.id < lastId) handled.clear();
      lastId = want.id;
    }
    const key = want ? `${want.id}:${want.title || ""}:${want.artist || ""}:${want.durationMs || 0}` : "";
    if (want && want.id > 0 && !handled.has(key)) {
      handled.set(key, now);
      const did = await answerWant(want, { port, log });
      if (did) answered += 1;
      if (once && did) return { answered };
    }
    await sleep(intervalMs);
  }
}

module.exports = { runBridge, answerWant, getWant, postLyrics };
