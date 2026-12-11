"use strict";

// Normalize the extension's cached payload with the shipped normalizer: does it
// produce the same lines[]/words[] shape the player was missing?
const { evaluate } = require("../src/cdp");
const { normalize } = require("../src/lyrics");

const TRACK = process.argv[2] || "1JoB7CiIwTpCfM3RxdOcIJ";

const EXPR = `(async () => {
  const cache = await caches.open("SpicyLyrics_LyricsStore_g1");
  const keys = await cache.keys();
  const hit = keys.find((k) => k.url.endsWith("/${TRACK}"));
  if (!hit) return null;
  const wrapped = await (await cache.match(hit)).json();
  return wrapped.Content || null;
})()`;

(async () => {
  const content = await evaluate(EXPR, { timeoutMs: 8000 });
  if (!content) return console.log("no cache entry");
  const normalized = normalize(content, { trackId: TRACK });
  console.log("type", normalized.type, "source", normalized.source, "lines", normalized.lineCount, "words", normalized.wordCount);
  const first = normalized.lines[0];
  console.log("line0", first.text, "| start", first.startMs, "end", first.endMs, "words", first.words.length);
  console.log("word0", JSON.stringify(first.words[0]));
})().catch((error) => console.error("FAIL", error.message));
