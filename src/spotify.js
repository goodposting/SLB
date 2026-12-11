"use strict";

const { config, saveConfig } = require("./config");
const { httpJson } = require("./http");
const { currentCode } = require("./totp");
const { discoverHashes } = require("./hashes");
const { evaluate } = require("./cdp");
const debug = require("./debug");

const TOKEN_URL = "https://open.spotify.com/api/token";
const PARTNER_URL = "https://api-partner.spotify.com/pathfinder/v1/query";
const LIVE_PROBE_MS = 30000;
let lastLiveProbeAt = 0;

function spotifyHeaders(cfg, extra = {}) {
  return {
    "User-Agent": cfg.ua,
    Accept: "application/json",
    "Accept-Language": "en-US,en;q=0.9",
    Referer: "https://open.spotify.com/",
    "App-Platform": "WebPlayer",
    ...extra,
  };
}

function tokenIsFresh(cfg, skewMs = 90000) {
  return Boolean(cfg.access_token) && Number(cfg.token_expires_at) - Date.now() > skewMs;
}

async function mintTokenFromDc(sp_dc, cfg = config()) {
  try {
    const result = await attemptMint(sp_dc, cfg, await currentCode(cfg.ua));
    if (result) return result;
  } catch (error) {
    // fall through to forced rediscovery
  }
  // Secrets/versions rotate with Spotify deploys: rediscover once, bypassing
  // the cache, then try the fresh pairs before reporting failure.
  const fresh = await currentCode(cfg.ua, { force: true });
  const result = await attemptMint(sp_dc, cfg, fresh);
  if (result) return result;
  throw new Error("Spotify rejected every TOTP secret; the token endpoint changed.");
}

async function attemptMint(sp_dc, cfg, candidates) {
  let last = null;
  for (const candidate of candidates.slice(0, 6)) {
    const url = `${TOKEN_URL}?reason=init&productType=web-player&totp=${encodeURIComponent(candidate.code)}` +
      `&totpVer=${candidate.version}&totpServer=${encodeURIComponent(candidate.code)}`;
    const res = await httpJson(url, {
      headers: spotifyHeaders(cfg, { Cookie: `sp_dc=${sp_dc}` }),
      timeoutMs: 15000,
    });
    last = res;
    if (res.status === 200 && res.json && typeof res.json.accessToken === "string") {
      return {
        access_token: res.json.accessToken,
        token_expires_at: Number(res.json.accessTokenExpirationTimestampMs) || Date.now() + 50 * 60 * 1000,
        token_is_anonymous: Boolean(res.json.isAnonymous),
        token_client_id: res.json.clientId || "",
      };
    }
    // A 400/401 means this secret pair is dead; another candidate may work.
    if (res.status !== 400 && res.status !== 401) break;
  }
  if (last && last.status !== 400 && last.status !== 401) {
    throw new Error(`Spotify token request failed (HTTP ${last.status}: ${String(last.text || "").slice(0, 200)})`);
  }
  return null;
}

// Reads the live web-player token from a devtools port that is ALREADY open on
// the local Spotify client. Spotify exposes 8088 by default; 9222+ are probed
// for setups that remap it. SLB never launches anything; if no port answers,
// this returns null and the caller reports the real fix.
async function readLocalPlayerToken() {
  const live = await evaluate("Spicetify?.Platform?.AuthorizationAPI?.getState?.()?.token || null", { timeoutMs: 5000 });
  if (!live || typeof live.accessToken !== "string") return null;
  return live;
}

// No cookie, no client: Spotify still mints an anonymous web token. It is
// enough for the partner catalog (search, track metadata) but Spicy refuses it
// and lrclib needs none, so lyrics keep working through the fallback.
async function mintAnonymousToken(cfg = config()) {
  const candidates = await currentCode(cfg.ua);
  let last = null;
  for (const candidate of candidates.slice(0, 6)) {
    const url = `${TOKEN_URL}?reason=init&productType=web-player&totp=${encodeURIComponent(candidate.code)}` +
      `&totpVer=${candidate.version}&totpServer=${encodeURIComponent(candidate.code)}`;
    const res = await httpJson(url, {
      headers: spotifyHeaders(cfg),
      timeoutMs: 15000,
    });
    last = res;
    if (res.status === 200 && res.json && typeof res.json.accessToken === "string") {
      return {
        access_token: res.json.accessToken,
        token_expires_at: Number(res.json.accessTokenExpirationTimestampMs) || Date.now() + 50 * 60 * 1000,
        token_is_anonymous: Boolean(res.json.isAnonymous),
        token_client_id: res.json.clientId || "",
      };
    }
    if (res.status !== 400 && res.status !== 401) break;
  }
  if (last && last.status !== 400 && last.status !== 401) {
    throw new Error(`Spotify anonymous token request failed (HTTP ${last.status}: ${String(last.text || "").slice(0, 200)})`);
  }
  return null;
}

async function refreshToken({ force = false } = {}) {
  const cfg = config();
  // A fresh anonymous token is only good for catalog calls; a real one gets
  // returned without any network work.
  if (!force && tokenIsFresh(cfg) && !cfg.token_is_anonymous) {
    debug.log("token", "using cached token", debug.fingerprint(cfg.access_token));
    return cfg.access_token;
  }

  const envToken = process.env.SLB_TOKEN;
  if (envToken) {
    debug.log("token", "using SLB_TOKEN from the environment", debug.fingerprint(envToken));
    saveConfig({ access_token: envToken, token_expires_at: Date.now() + 50 * 60 * 1000, token_is_anonymous: false });
    return envToken;
  }

  if (!cfg.sp_dc && process.env.SLB_SP_DC) {
    debug.log("token", "taking sp_dc from SLB_SP_DC");
    saveConfig({ sp_dc: process.env.SLB_SP_DC });
    return refreshToken({ force });
  }

  if (config().sp_dc) {
    debug.log("token", "minting from sp_dc", `cookie ${debug.fingerprint(config().sp_dc)}`);
    const minted = await debug.timed("token", "mint", () => mintTokenFromDc(config().sp_dc));
    if (minted.token_is_anonymous) {
      throw new Error("The sp_dc cookie produced an anonymous token. It is expired or invalid; export a fresh one from open.spotify.com.");
    }
    saveConfig({
      access_token: minted.access_token,
      token_expires_at: minted.token_expires_at,
      token_is_anonymous: false,
      token_client_id: minted.token_client_id,
    });
    debug.log("token", "minted", `${debug.fingerprint(minted.access_token)} until ${new Date(minted.token_expires_at).toISOString()}`);
    return minted.access_token;
  }

  // No cookie on file: borrow the client's own live token when its devtools
  // port happens to be open. Still request-only, nothing is launched.
  if (force || Date.now() - lastLiveProbeAt > LIVE_PROBE_MS) {
    lastLiveProbeAt = Date.now();
    debug.log("token", "probing the running Spotify client");
    const live = await readLocalPlayerToken();
    if (live && live.accessToken && !live.isAnonymous) {
      const expires = Number(live.accessTokenExpirationTimestampMs) || Date.now() + 50 * 60 * 1000;
      saveConfig({
        access_token: live.accessToken,
        token_expires_at: expires,
        token_is_anonymous: false,
      });
      debug.log("token", "borrowed the client token", `${debug.fingerprint(live.accessToken)} until ${new Date(expires).toISOString()}`);
      return live.accessToken;
    }
  }

  if (!force && tokenIsFresh(cfg) && cfg.token_is_anonymous) {
    debug.log("token", "reusing cached anonymous token");
    return cfg.access_token;
  }

  debug.log("token", "minting anonymously (no sp_dc, no live client)");
  const anonymous = await mintAnonymousToken(config());
  if (anonymous) {
    saveConfig({ ...anonymous, token_is_anonymous: true });
    return anonymous.access_token;
  }

  if (tokenIsFresh(config())) return config().access_token;
  throw new Error("No Spotify credential. Run `node slb.js login --dc <sp_dc>` once (or set SLB_SP_DC / SLB_TOKEN).");
}

async function getToken(options = {}) {
  return refreshToken(options);
}

function parseTrackId(input) {
  if (!input) return null;
  const text = String(input).trim();
  const uri = /^spotify:track:([A-Za-z0-9]{16,})/.exec(text);
  if (uri) return uri[1];
  const url = /open\.spotify\.com\/track\/([A-Za-z0-9]{16,})/.exec(text);
  if (url) return url[1];
  const bare = /^[A-Za-z0-9]{22}$/.exec(text);
  if (bare) return bare[0];
  return null;
}

function normalizeText(value) {
  return String(value || "")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function scoreCandidate(track, wanted) {
  const wantedTitle = normalizeText(wanted.title);
  const trackTitle = normalizeText(track.name);
  let score = 0;
  if (wantedTitle && trackTitle === wantedTitle) score += 60;
  else if (wantedTitle && trackTitle.includes(wantedTitle)) score += 35;
  else if (wantedTitle && wantedTitle.includes(trackTitle)) score += 25;

  const wantedArtist = normalizeText(wanted.artist);
  const artistNames = (track.artists || []).map(normalizeText);
  if (wantedArtist && artistNames.some((name) => name === wantedArtist)) score += 30;
  else if (wantedArtist && artistNames.some((name) => name.includes(wantedArtist) || wantedArtist.includes(name))) score += 18;

  const duration = Number(track.durationMs || 0);
  const wantedDuration = Number(wanted.durationMs || 0);
  if (duration > 0 && wantedDuration > 0) {
    const delta = Math.abs(duration - wantedDuration);
    if (delta <= 1500) score += 40;
    else if (delta <= 5000) score += 22;
    else if (delta <= 12000) score += 8;
    else score -= 10;
  }
  return score;
}

function collectTrackNodes(node, out) {
  if (node === null || typeof node !== "object") return out;
  if (node.__typename === "Track" && typeof node.uri === "string" && node.uri.startsWith("spotify:track:")) {
    const artists = [];
    const items = node.artists && node.artists.items;
    if (Array.isArray(items)) {
      for (const item of items) {
        const name = item && item.profile && item.profile.name;
        if (typeof name === "string") artists.push(name);
      }
    }
    out.push({
      id: node.uri.split(":").pop(),
      uri: node.uri,
      name: typeof node.name === "string" ? node.name : "",
      artists,
      durationMs: Number(node.duration && node.duration.totalMilliseconds) || 0,
    });
  }
  for (const value of Object.values(node)) collectTrackNodes(value, out);
  return out;
}

function dedupeTracks(tracks) {
  const seen = new Map();
  for (const track of tracks) {
    if (!seen.has(track.id)) seen.set(track.id, track);
  }
  return [...seen.values()];
}

async function gqlSearch(op, hash, variables, token, cfg) {
  const params = new URLSearchParams({
    operationName: op,
    variables: JSON.stringify(variables),
    extensions: JSON.stringify({ persistedQuery: { version: 1, sha256Hash: hash } }),
  });
  const res = await httpJson(PARTNER_URL + "?" + params.toString(), {
    headers: spotifyHeaders(cfg, {
      Authorization: `Bearer ${token}`,
      "app-platform": "WebPlayer",
      "content-type": "application/json",
    }),
    timeoutMs: 15000,
  });
  if (res.status !== 200 || !res.json) return { tracks: [], error: `HTTP ${res.status}: ${String(res.text).slice(0, 160)}` };
  if (res.json.errors && res.json.errors.length) {
    return { tracks: [], error: res.json.errors.map((e) => e.message || JSON.stringify(e)).join("; ").slice(0, 200) };
  }
  return { tracks: dedupeTracks(collectTrackNodes(res.json, [])), error: null };
}

async function searchTracks(term, { limit = 10, durationMs = 0 } = {}) {
  // Hashes rotate with Spotify deploys; refresh them before trusting the
  // cached pair so search doesn't silently die after an update.
  try {
    await discoverHashes();
  } catch {
    // Mining is best-effort; known hashes below still get a shot.
  }

  let token = await getToken();
  const variables = {
    searchTerm: term,
    limit,
    offset: 0,
    numberOfTopResults: Math.min(limit, 10),
    includeAudiobooks: false,
    includeArtistHasConcertsField: false,
    includeLocalConcertsField: false,
    includePreReleases: false,
    includeAuthors: false,
  };

  const attempt = async () => {
    const cfg = config();
    const attempts = [
      ["searchDesktop", cfg.search_desktop_hash],
      ["searchModalResults", cfg.search_modal_hash],
    ];
    let lastError = null;
    for (const [op, hash] of attempts) {
      if (!hash) continue;
      const result = await gqlSearch(op, hash, variables, token, cfg);
      if (result.tracks.length > 0) {
        if (durationMs > 0) {
          result.tracks.sort((a, b) => scoreCandidate(b, { title: term, artist: "", durationMs }) - scoreCandidate(a, { title: term, artist: "", durationMs }));
        }
        return { tracks: result.tracks, error: null };
      }
      lastError = result.error;
    }
    return { tracks: [], error: lastError };
  };

  let result = await attempt();
  if (result.tracks.length === 0 && result.error && /persisted|not found|404/i.test(result.error)) {
    await discoverHashes({ force: true });
    result = await attempt();
  }
  // A borrowed client token can be revoked before its timestamp says so.
  if (result.tracks.length === 0 && result.error && /401|invalid.*token|expired.*token/i.test(result.error)) {
    token = await refreshToken({ force: true });
    result = await attempt();
  }
  if (result.tracks.length === 0 && result.error) throw new Error(result.error);
  return result.tracks;
}

async function resolveTrack({ title, artist, album = "", durationMs = 0 }) {
  const term = [title, artist].filter(Boolean).join(" ").trim();
  if (!term) throw new Error("Need a title or artist to search for.");
  const tracks = await searchTracks(term, { limit: 10, durationMs });
  if (tracks.length === 0) return null;
  const wanted = { title, artist, album, durationMs };
  tracks.sort((a, b) => scoreCandidate(b, wanted) - scoreCandidate(a, wanted));
  return tracks[0];
}

module.exports = {
  getToken,
  refreshToken,
  readLocalPlayerToken,
  mintTokenFromDc,
  mintAnonymousToken,
  parseTrackId,
  searchTracks,
  resolveTrack,
  spotifyHeaders,
  tokenIsFresh,
};
