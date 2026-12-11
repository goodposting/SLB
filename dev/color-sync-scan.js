"use strict";

// Which tracks have word-level syllables on Spotify's own lyrics endpoint?
// Uses the client-token flow; prints syncType and syllable counts only.
const crypto = require("node:crypto");
const { config } = require("../src/config");
const { getToken, mintAnonymousToken, searchTracks } = require("../src/spotify");
const { httpJson } = require("../src/http");

const CLIENT_TOKEN_URL = "https://clienttoken.spotify.com/v1/clienttoken";
const COLORS_URL = "https://spclient.wg.spotify.com/color-lyrics/v2/track";

function headers(token, extra = {}) {
  return {
    "User-Agent": config().ua,
    Accept: "application/json",
    "App-Platform": "WebPlayer",
    Referer: "https://open.spotify.com/",
    Origin: "https://open.spotify.com",
    Authorization: `Bearer ${token}`,
    ...extra,
  };
}

async function mintClientToken(token) {
  const cfg = config();
  let clientId = cfg.token_client_id || "";
  if (!clientId) {
    const anon = await mintAnonymousToken(cfg);
    clientId = (anon && anon.token_client_id) || "";
  }
  const body = {
    client_data: {
      client_version: "1.2.63.292.g2a4d0b4a",
      client_id: clientId,
      js_sdk_data: {
        device_brand: "unknown", device_model: "unknown",
        os: "windows", os_version: "10.0.0",
        device_id: crypto.randomUUID(), device_type: "computer",
      },
    },
  };
  const res = await httpJson(CLIENT_TOKEN_URL, {
    method: "POST",
    headers: headers(token, { "Content-Type": "application/json" }),
    body: JSON.stringify(body),
    timeoutMs: 15000,
  });
  return res.json && res.json.granted_token ? res.json.granted_token.token : null;
}

async function scan(token, clientToken, track) {
  const url = `${COLORS_URL}/${track.id}?format=json&vocalRemoval=false&market=from_token`;
  const res = await httpJson(url, {
    headers: headers(token, { "client-token": clientToken }),
    timeoutMs: 15000,
  });
  const lyrics = res.json && res.json.lyrics;
  const lines = lyrics && Array.isArray(lyrics.lines) ? lyrics.lines : [];
  const syllables = lines.reduce((sum, line) => sum + (Array.isArray(line.syllables) ? line.syllables.length : 0), 0);
  const label = `${track.name} — ${(track.artists || []).join(", ")}`.slice(0, 48);
  console.log(`${res.status}  sync=${(lyrics && lyrics.syncType) || "-"}  lines=${lines.length}  syllables=${syllables}  ${label}`);
}

(async () => {
  const token = await getToken();
  const clientToken = await mintClientToken(token);
  if (!clientToken) return console.log("no client token");
  const queries = process.argv.slice(2);
  const ids = [];
  for (const query of queries.length ? queries : ["pashanim", "nizi19", "sabrina carpenter espresso"]) {
    const tracks = await searchTracks(query, { limit: 5 });
    for (const track of tracks) ids.push(track);
  }
  for (const track of ids.slice(0, 18)) await scan(token, clientToken, track);
})().catch((error) => console.error("FAIL", error.message));
