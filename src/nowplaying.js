"use strict";

// Live view of the local Spotify client, read-only through the devtools port it
// already exposes. SLB never launches or configures anything here: the same
// page that renders the player answers with its own track and progress. The
// server only uses this for diagnostics (doctor, token borrow, client cache);
// the lyrics API itself is request-only.

const { evaluate, findSpotifyPage } = require("./cdp");

const NOW_PLAYING_EXPRESSION = `(() => {
  try {
    const player = Spicetify && Spicetify.Player;
    if (!player || !player.data || !player.data.item) return null;
    const item = player.data.item;
    const uri = item.uri || "";
    return {
      uri,
      id: uri.indexOf("spotify:track:") === 0 ? uri.split(":").pop() : "",
      name: item.name || "",
      artists: Array.isArray(item.artists) ? item.artists.map((a) => a && a.name).filter(Boolean) : [],
      album: item.album && item.album.name ? item.album.name : "",
      durationMs: item.duration && item.duration.milliseconds ? item.duration.milliseconds : 0,
      progressMs: typeof player.getProgress === "function" ? player.getProgress() : 0,
      isPlaying: typeof player.isPlaying === "function" ? player.isPlaying() : false,
      sampledAt: Date.now()
    };
  } catch (error) {
    return null;
  }
})()`;

async function sampleNowPlaying(options = {}) {
  const raw = await evaluate(NOW_PLAYING_EXPRESSION, options);
  return normalizeSample(raw);
}

// Same read, but says which half was missing: no devtools port at all, or a
// port with nothing loaded in the player. Useful to tell "open Spotify" apart
// from "press play".
async function probeSpotify(options = {}) {
  const target = await findSpotifyPage();
  if (!target) return { port: false, sample: null };
  const raw = await evaluate(NOW_PLAYING_EXPRESSION, options);
  return { port: target.port, sample: normalizeSample(raw) };
}

function normalizeSample(raw) {
  if (!raw || typeof raw !== "object") return null;
  return {
    uri: String(raw.uri || ""),
    id: String(raw.id || ""),
    name: String(raw.name || ""),
    artists: Array.isArray(raw.artists) ? raw.artists.map(String) : [],
    album: String(raw.album || ""),
    durationMs: Number(raw.durationMs) || 0,
    progressMs: Number(raw.progressMs) || 0,
    isPlaying: Boolean(raw.isPlaying),
    sampledAt: Number(raw.sampledAt) || Date.now(),
  };
}

module.exports = {
  NOW_PLAYING_EXPRESSION,
  sampleNowPlaying,
  probeSpotify,
};
