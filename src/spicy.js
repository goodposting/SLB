"use strict";

const { config, readCache, writeCache } = require("./config");
const { httpJson } = require("./http");
const { getToken, refreshToken } = require("./spotify");
const { unpackPacked } = require("./objpack");
const debug = require("./debug");

const API_BASE = process.env.SLB_SPICY_API || "https://api.spicylyrics.org";
const LYRICS_CACHE_TTL_MS = 6 * 60 * 60 * 1000;

function spicyHeaders(cfg, token, extra = {}) {
  return {
    "User-Agent": cfg.ua,
    Accept: "*/*",
    "Accept-Language": "en-US,en;q=0.9",
    Origin: "https://xpui.app.spotify.com",
    Referer: "https://xpui.app.spotify.com/",
    "X-mode": "2",
    "Content-Type": "application/json",
    "SpicyLyrics-Version": cfg.spicy_version,
    Authorization: token,
    "SpicyLyrics-WebAuth": `Bearer ${token}`,
    ...extra,
  };
}

async function querySpicy(token, queries, { timeoutMs = 20000 } = {}) {
  const cfg = config();
  const res = await httpJson(`${API_BASE}/query`, {
    method: "POST",
    headers: spicyHeaders(cfg, token),
    body: JSON.stringify({ queries, client: { version: cfg.spicy_version } }),
    timeoutMs,
  });
  if (res.status !== 200 || !res.json) {
    throw new Error(`Spicy API HTTP ${res.status}: ${String(res.text).slice(0, 200)}`);
  }
  const jobs = res.json.queries || [];
  const result = jobs.find((job) => job && job.operationId === "0");
  if (!result || !result.result) {
    const notice = jobs.find((job) => job && job._notice);
    throw new Error(notice && notice._notice ? notice._notice.slice(0, 200) : "Spicy API returned no result");
  }
  return result.result;
}

// Decode once and decide whether the payload can actually be played. Spicy
// answers 200 for tracks it only has plain text on (Type "Static"); those must
// never be cached or handed to the renderer.
function inspectPayload(data) {
  try {
    const decoded = unpackPacked(data);
    const lines = Array.isArray(decoded.Content) ? decoded.Content
      : Array.isArray(decoded.Lines) ? decoded.Lines
      : null;
    const timed = Boolean(lines && lines.some((line) => line && (
      Number.isFinite(Number(line.StartTime)) ||
      (line.Lead && Array.isArray(line.Lead.Syllables) && line.Lead.Syllables.length > 0))));
    const why = timed ? "" : decoded.Type === "Static" ? "static text only" : "no timed lines";
    return { timed, why };
  } catch (error) {
    return { timed: false, why: error.message };
  }
}

async function fetchLyricsPacked(trackId, { force = false, token = null } = {}) {
  const cacheKey = `lyrics-${trackId}`;
  if (!force) {
    const cached = readCache(cacheKey, LYRICS_CACHE_TTL_MS);
    // Old builds cached static payloads; treat those as misses so the track can
    // heal itself instead of lying for six hours.
    if (cached && cached.data && inspectPayload(cached.data).timed) {
      debug.log("spicy", "cache hit", { trackId });
      return cached;
    }
  }

  let accessToken = token || (await getToken());
  let result;
  const request = () => querySpicy(accessToken, [
    { operation: "lyrics", variables: { id: trackId, auth: "SpicyLyrics-WebAuth" } },
  ]);

  result = await debug.timed("spicy", `query ${trackId}`, request);
  debug.log("spicy", "answer", {
    httpStatus: result.httpStatus,
    format: result.format,
    bytes: JSON.stringify(result.data).length,
  });

  // A stale web-player token surfaces as Spotify's own 401. Refresh once, but
  // skip the retry when the only credential available is anonymous: Spicy
  // refuses those by design and the lrclib fallback is the honest answer.
  if (result.httpStatus === 401 && !token) {
    accessToken = await refreshToken({ force: true });
    if (!config().token_is_anonymous) result = await request();
  }

  if (result.httpStatus !== 200 || !result.data) {
    const detail = result.data && result.data.error ? result.data.error : `httpStatus ${result.httpStatus}`;
    throw new Error(`Spicy lyrics failed for ${trackId}: ${detail}`);
  }

  const inspected = inspectPayload(result.data);
  if (!inspected.timed) {
    debug.log("spicy", "unplayable payload", { trackId, why: inspected.why });
    throw new Error(`Spicy lyrics failed for ${trackId}: ${inspected.why}`);
  }

  const entry = {
    id: trackId,
    httpStatus: result.httpStatus,
    format: result.format || "json",
    data: result.data,
    fetchedAt: Date.now(),
  };
  writeCache(cacheKey, entry);
  return entry;
}

module.exports = {
  API_BASE,
  querySpicy,
  fetchLyricsPacked,
  spicyHeaders,
};
