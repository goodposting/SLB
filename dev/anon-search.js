"use strict";

// Does the partner search endpoint accept an anonymous (no-cookie) web token?
// If yes, title→id resolution can work without any login; only Spicy needs the
// real session.
const { config } = require("../src/config");
const { httpJson } = require("../src/http");
const { currentCode } = require("../src/totp");

const PARTNER_URL = "https://api-partner.spotify.com/pathfinder/v1/query";

function headers(ua, token, extra = {}) {
  return {
    "User-Agent": ua,
    Accept: "application/json",
    Referer: "https://open.spotify.com/",
    "app-platform": "WebPlayer",
    "content-type": "application/json",
    Authorization: `Bearer ${token}`,
    ...extra,
  };
}

async function mintAnonymous(ua) {
  const candidates = await currentCode(ua);
  for (const candidate of candidates.slice(0, 6)) {
    const url = "https://open.spotify.com/api/token?reason=init&productType=web-player" +
      `&totp=${encodeURIComponent(candidate.code)}&totpVer=${candidate.version}&totpServer=${encodeURIComponent(candidate.code)}`;
    const res = await httpJson(url, { headers: headers(ua, ""), timeoutMs: 15000 });
    if (res.status === 200 && res.json && res.json.accessToken) {
      return { token: res.json.accessToken, anonymous: Boolean(res.json.isAnonymous) };
    }
    if (res.status !== 400 && res.status !== 401) break;
  }
  return null;
}

async function search(token) {
  const cfg = config();
  const variables = {
    searchTerm: "pashanim heisser sommer",
    limit: 5,
    offset: 0,
    numberOfTopResults: 5,
    includeAudiobooks: false,
    includeArtistHasConcertsField: false,
    includeLocalConcertsField: false,
    includePreReleases: false,
    includeAuthors: false,
  };
  const params = new URLSearchParams({
    operationName: "searchDesktop",
    variables: JSON.stringify(variables),
    extensions: JSON.stringify({ persistedQuery: { version: 1, sha256Hash: cfg.search_desktop_hash } }),
  });
  const res = await httpJson(`${PARTNER_URL}?${params}`, { headers: headers(cfg.ua, token), timeoutMs: 15000 });
  const text = String(res.text || "");
  let names = [];
  try {
    const json = JSON.parse(text);
    const walk = (node) => {
      if (!node || typeof node !== "object") return;
      if (node.__typename === "Track" && node.name) names.push(node.name);
      for (const value of Object.values(node)) walk(value);
    };
    walk(json);
  } catch {
    // Leave names empty.
  }
  console.log(`status ${res.status} tracks ${names.length} ${names.slice(0, 3).join(" | ")}`);
  if (res.status !== 200) console.log(text.replace(/\s+/g, " ").slice(0, 200));
}

(async () => {
  const cfg = config();
  const anon = await mintAnonymous(cfg.ua);
  console.log("anon:", anon ? `${anon.token.length} chars anonymous=${anon.anonymous}` : "none");
  if (anon) await search(anon.token);
  console.log("real:");
  if (cfg.access_token) await search(cfg.access_token);
})().catch((error) => console.error("FAIL", error.message));
