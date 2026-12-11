"use strict";

// Compare Spicy and lrclib timings for the same track. A constant gap means
// the provider's data is shifted against the record; a growing gap means a
// clock problem in the player.
const { resolveLyrics } = require("../src/library");
const { probeSpotify } = require("../src/nowplaying");
const { fetchLrclib, normalizeLrclib } = require("../src/lrclib");
const { fetchLyricsPacked } = require("../src/spicy");
const { fromPacked } = require("../src/lyrics");

function stamp(ms) {
  const total = Math.max(0, Math.round(ms / 100) * 100);
  const minutes = Math.floor(total / 60000);
  const seconds = ((total % 60000) / 1000).toFixed(1);
  return `${minutes}:${seconds.padStart(4, "0")}`;
}

async function compare(label, id, title, artist, durationMs) {
  console.log(`\n== ${label} — ${title} (${id || "no id"})`);
  let spicy = null;
  if (id) {
    try {
      spicy = fromPacked((await fetchLyricsPacked(id)).data, { trackId: id });
    } catch (error) {
      console.log("spicy:", error.message);
    }
  }
  const hit = await fetchLrclib({ title, artist, durationMs }).catch(() => null);
  const lrc = hit ? normalizeLrclib(hit) : null;
  if (!lrc) console.log("lrclib: no hit");
  const count = Math.max(spicy ? spicy.lines.length : 0, lrc ? lrc.lines.length : 0);
  for (let i = 0; i < Math.min(count, 10); i++) {
    const a = spicy && spicy.lines[i] ? `${stamp(spicy.lines[i].startMs)}  ${spicy.lines[i].text.slice(0, 46)}` : "";
    const b = lrc && lrc.lines[i] ? `${stamp(lrc.lines[i].startMs)}  ${lrc.lines[i].text.slice(0, 46)}` : "";
    const delta = spicy && lrc && spicy.lines[i] && lrc.lines[i]
      ? `${(spicy.lines[i].startMs - lrc.lines[i].startMs) >= 0 ? "+" : ""}${((spicy.lines[i].startMs - lrc.lines[i].startMs) / 1000).toFixed(2)}s`
      : "";
    console.log(String(i).padStart(2), "| spicy", a.padEnd(56), "| lrclib", b.padEnd(56), delta);
  }
}

(async () => {
  await compare("known", "1dXz9LsYZM1hXpHz6X3UYc", "Es wird ein heißer Sommer feat. Nizi19 (Bonus)", "Pashanim", 110769);
  const { sample } = await probeSpotify();
  if (sample && sample.id) {
    await compare("playing", sample.id, sample.name, sample.artists.join(", "), sample.durationMs);
  }
})().catch((error) => console.error("FAIL", error.message));
