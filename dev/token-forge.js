"use strict";

// Can a token be fabricated? Two checks:
//   1. mint an anonymous token with NO cookie at all, then ask Spicy what it thinks
//   2. send a hand-made random bearer, same request
// Whatever the answer, it settles whether login can be skipped.
const { config } = require("../src/config");
const { httpJson } = require("../src/http");
const { currentCode } = require("../src/totp");
const { querySpicy } = require("../src/spicy");

const TOKEN_URL = "https://open.spotify.com/api/token";
const TRACK = "1dXz9LsYZM1hXpHz6X3UYc";

function uaHeaders(ua, extra = {}) {
  return {
    "User-Agent": ua,
    Accept: "application/json",
    "Accept-Language": "en-US,en;q=0.9",
    Referer: "https://open.spotify.com/",
    "App-Platform": "WebPlayer",
    ...extra,
  };
}

function shape(token) {
  const parts = token.split(".");
  return {
    length: token.length,
    prefix: token.slice(0, 10),
    dots: parts.length - 1,
    jwtLike: parts.length === 3 && /^ey[A-Za-z0-9_-]+$/.test(parts[0]),
  };
}

async function mintAnonymous(ua) {
  const candidates = await currentCode(ua);
  for (const candidate of candidates.slice(0, 6)) {
    const url = `${TOKEN_URL}?reason=init&productType=web-player` +
      `&totp=${encodeURIComponent(candidate.code)}&totpVer=${candidate.version}` +
      `&totpServer=${encodeURIComponent(candidate.code)}`;
    const res = await httpJson(url, { headers: uaHeaders(ua), timeoutMs: 15000 });
    console.log(`mint v${candidate.version}: HTTP ${res.status}`);
    if (res.status === 200 && res.json && res.json.accessToken) return res.json;
    if (res.status !== 400 && res.status !== 401) break;
  }
  return null;
}

async function askSpicy(label, token) {
  try {
    const result = await querySpicy(token, [
      { operation: "lyrics", variables: { id: TRACK, auth: "SpicyLyrics-WebAuth" } },
    ]);
    console.log(`${label}: httpStatus=${result.httpStatus} format=${result.format} hasData=${Boolean(result.data)}`);
    if (result.data && result.data.error) console.log(`  error: ${result.data.error}`);
  } catch (error) {
    console.log(`${label}: rejected -> ${error.message.slice(0, 180)}`);
  }
}

(async () => {
  const cfg = config();
  console.log("cached token:", JSON.stringify(shape(cfg.access_token || "")));

  const anon = await mintAnonymous(cfg.ua);
  if (!anon) {
    console.log("anonymous mint: no token returned");
  } else {
    console.log("anonymous token:", JSON.stringify(shape(anon.accessToken)), "isAnonymous=", anon.isAnonymous);
    await askSpicy("anonymous token -> spicy", anon.accessToken);
  }

  const fake = "BQ" + "x".repeat(120);
  console.log("fake token:", JSON.stringify(shape(fake)));
  await askSpicy("fake token -> spicy", fake);
})().catch((error) => console.error("FAIL", error.message));
