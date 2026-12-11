"use strict";

// What does Spicy actually put on each Content entry? Word timings may live in
// a field the normalizer is not reading.
const { fetchLyricsPacked } = require("../src/spicy");
const { unpackPacked } = require("../src/objpack");
const { probeSpotify } = require("../src/nowplaying");

(async () => {
  let id = process.argv[2];
  if (!id) {
    const { sample } = await probeSpotify();
    id = sample && sample.id;
  }
  if (!id) return console.log("no id");
  const entry = await fetchLyricsPacked(id);
  const decoded = unpackPacked(entry.data);
  console.log("track", id, "format", entry.format, "top keys", Object.keys(decoded));
  const content = decoded.Content || [];
  console.log("content", content.length);
  for (let i = 0; i < Math.min(content.length, 3); i++) {
    const line = content[i];
    console.log(`\n-- line ${i} keys:`, Object.keys(line));
    console.log(JSON.stringify(line, null, 1).slice(0, 1400));
  }
})().catch((error) => console.error("FAIL", error.message));
