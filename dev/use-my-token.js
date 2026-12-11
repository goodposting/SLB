"use strict";

// Use the live session token end to end: Spicy, then SLB's resolver, then the
// server. Prints a fingerprint of the token, never the token itself.
const { config } = require("../src/config");
const { getToken } = require("../src/spotify");
const { querySpicy } = require("../src/spicy");
const { fromPacked } = require("../src/lyrics");
const { resolveLyrics } = require("../src/library");
const { probeSpotify } = require("../src/nowplaying");

const FALLBACK = {
  id: "1dXz9LsYZM1hXpHz6X3UYc",
  title: "Es wird ein heißer Sommer feat. Nizi19 (Bonus)",
  artist: "Pashanim",
};

function fingerprint(token) {
  return `${token.slice(0, 10)}…${token.slice(-4)} (${token.length} chars)`;
}

function stamp(ms) {
  const total = Math.max(0, ms);
  const minutes = Math.floor(total / 60000);
  const seconds = ((total % 60000) / 1000).toFixed(2);
  return `${minutes}:${seconds.padStart(5, "0")}`;
}

(async () => {
  const token = await getToken();
  const cfg = config();
  console.log("token        ", fingerprint(token));
  console.log("expires      ", new Date(cfg.token_expires_at).toISOString(), "| anonymous:", Boolean(cfg.token_is_anonymous));

  const { sample } = await probeSpotify();
  const live = sample ? sample.id : null;
  console.log("live track   ", sample ? `${sample.name} — ${sample.artists.join(", ")} (${live})` : "(none playing)");

  const target = live || FALLBACK.id;
  const result = await querySpicy(token, [
    { operation: "lyrics", variables: { id: target, auth: "SpicyLyrics-WebAuth" } },
  ]);
  console.log("spicy        ", `httpStatus=${result.httpStatus} format=${result.format} bytes=${JSON.stringify(result.data).length}`);

  if (result.httpStatus !== 200) {
    console.log("data         ", JSON.stringify(result.data));
  } else {
    try {
      const normalized = fromPacked(result.data, { trackId: target });
      console.log("decoded      ", `${normalized.lineCount} lines / ${normalized.wordCount} words / source=${normalized.source}`);
      for (const line of normalized.lines.slice(0, 2)) {
        console.log(`  ${stamp(line.startMs)}  ${line.text}`);
      }
    } catch (error) {
      console.log("decoded      ", `not playable -> ${error.message}`);
    }
  }

  try {
    const bundle = await resolveLyrics({ id: target, title: sample ? sample.name : FALLBACK.title, artist: sample ? sample.artists.join(", ") : FALLBACK.artist, force: true });
    console.log("resolver     ", `provider=${bundle.provider} source=${bundle.source} lines=${bundle.normalized.lineCount} words=${bundle.normalized.wordCount}`);
    if (bundle.spicyError) console.log("spicy error  ", bundle.spicyError);
  } catch (error) {
    console.log("resolver     ", `none for this track (${error.message})`);
  }

  if (target !== FALLBACK.id) {
    const known = await resolveLyrics({ id: FALLBACK.id, title: FALLBACK.title, artist: FALLBACK.artist, force: true });
    console.log("known track  ", `provider=${known.provider} source=${known.source} lines=${known.normalized.lineCount} words=${known.normalized.wordCount}`);
  }
})().catch((error) => console.error("FAIL", error.message));
