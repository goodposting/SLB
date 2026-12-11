"use strict";

// Can SLB reach Spotify's own word-synced lyrics? That needs a client-token,
// which is minted from the same web-player session. Print the shape, never the
// secrets.
const crypto = require("node:crypto");
const { config } = require("../src/config");
const { getToken, mintAnonymousToken } = require("../src/spotify");
const { httpJson } = require("../src/http");

const TRACK = process.argv[2] || "1JoB7CiIwTpCfM3RxdOcIJ";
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

(async () => {
  const cfg = config();
  const token = await getToken();
  let clientId = cfg.token_client_id || "";
  if (!clientId) {
    const anon = await mintAnonymousToken(cfg);
    clientId = (anon && anon.token_client_id) || "";
    console.log("clientId from anonymous mint:", clientId || "(still missing)");
  }
  console.log("token", token.length, "clientId", clientId || "(missing)");

  const body = {
    client_data: {
      client_version: "1.2.63.292.g2a4d0b4a",
      client_id: clientId,
      js_sdk_data: {
        device_brand: "unknown",
        device_model: "unknown",
        os: "windows",
        os_version: "10.0.0",
        device_id: crypto.randomUUID(),
        device_type: "computer",
      },
    },
  };
  const minted = await httpJson(CLIENT_TOKEN_URL, {
    method: "POST",
    headers: headers(token, { "Content-Type": "application/json" }),
    body: JSON.stringify(body),
    timeoutMs: 15000,
  });
  console.log("clienttoken http", minted.status, "keys", minted.json ? Object.keys(minted.json) : null);
  const granted = minted.json && minted.json.granted_token;
  if (!granted || !granted.token) {
    console.log("body", String(minted.text || "").slice(0, 300));
    return;
  }
  console.log("client token", granted.token.slice(0, 8) + "…", "type", minted.json.granted_token_type, "expires", granted.expires_after_seconds);

  const url = `${COLORS_URL}/${TRACK}?format=json&vocalRemoval=false&market=from_token`;
  const res = await httpJson(url, {
    headers: headers(token, { "client-token": granted.token }),
    timeoutMs: 15000,
  });
  console.log("color-lyrics http", res.status, "bytes", String(res.text || "").length);
  if (!res.json) {
    console.log(String(res.text || "").slice(0, 200));
    return;
  }
  const lines = res.json.lyrics && res.json.lyrics.lines;
  console.log("syncType", res.json.lyrics && res.json.lyrics.syncType, "lines", lines ? lines.length : 0);
  if (lines && lines[0]) console.log("line0", JSON.stringify(lines[0]).slice(0, 400));
})().catch((error) => console.error("FAIL", error.message));
