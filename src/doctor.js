"use strict";

// `node slb.js doctor` — one page that answers "why is this not working".
// Read-only: it inspects config, the running Spotify client, the local lyrics
// server, and (with --live) asks the providers for the current track.

const fs = require("node:fs");
const os = require("node:os");
const { config, CONFIG_FILE, listCache } = require("./config");
const { tokenIsFresh } = require("./spotify");
const { probeSpotify } = require("./nowplaying");
const { httpJson } = require("./http");
const { resolveLyrics } = require("./library");
const pkg = require("../package.json");

function tag(ok, warn = false) {
  if (ok) return "[ok]";
  return warn ? "[--]" : "[!!]";
}

async function serverStatus(port) {
  try {
    const res = await httpJson(`http://127.0.0.1:${port}/health`, { timeoutMs: 800 });
    if (res.status !== 200 || !res.json) return { up: false, port };
    return { up: true, port, health: res.json };
  } catch {
    return { up: false, port };
  }
}

async function runDoctor({ live = false, port = 8788 } = {}) {
  const cfg = config();
  const lines = [];
  const push = (ok, label, detail, warn = false) => {
    lines.push(`${tag(ok, warn)} ${label.padEnd(10)} ${detail}`);
  };

  lines.push(`SLB doctor ${pkg.version}`);
  push(true, "node", `${process.version} ${process.platform} ${process.arch}`);

  const configExists = fs.existsSync(CONFIG_FILE);
  push(configExists, "config", `${CONFIG_FILE}${configExists ? "" : " (created on first save)"}`, true);

  push(Boolean(cfg.sp_dc), "sp_dc", cfg.sp_dc ? `set (${cfg.sp_dc.length} chars)` : "missing (use login --dc, or a live client)", true);

  const expiresIn = cfg.token_expires_at ? Math.round((cfg.token_expires_at - Date.now()) / 1000) : null;
  const tokenOk = tokenIsFresh(cfg) && !cfg.token_is_anonymous;
  const tokenKind = !cfg.access_token ? "missing"
    : cfg.token_is_anonymous ? "anonymous (catalog only, Spicy will refuse)"
    : tokenIsFresh(cfg) ? `session, ${expiresIn}s left`
    : "expired";
  push(tokenOk, "token", tokenKind, Boolean(cfg.access_token));

  const playing = await probeSpotify();
  if (!playing.port) {
    push(false, "client", "no devtools port (8088/9222/9333/9229 closed); sp_dc is the fallback", true);
  } else if (!playing.sample) {
    push(true, "client", `port ${playing.port}, player idle`, true);
  } else {
    const sample = playing.sample;
    const label = `${sample.name}${sample.artists.length ? " — " + sample.artists.join(", ") : ""}`;
    push(true, "client", `port ${playing.port}, ${sample.isPlaying ? "playing" : "paused"}: ${label}`);
  }

  const server = await serverStatus(port);
  if (server.up) {
    const last = server.health.last;
    const lastText = !last
      ? "no lyrics yet"
      : last.provider === "none"
        ? "last request found nothing"
        : `${last.provider}${last.source ? "/" + last.source : ""}${last.client_cache ? " (client cache)" : ""} ${last.lines} lines`;
    const detail = `127.0.0.1:${port}, ${lastText}`;
    push(true, "server", detail);
  } else {
    push(false, "server", `127.0.0.1:${port} not answering (node slb.js serve)`, true);
  }

  const cache = listCache();
  const bytes = cache.reduce((sum, entry) => sum + entry.bytes, 0);
  push(true, "cache", `${cache.length} entries, ${(bytes / 1024).toFixed(1)} KB`);

  push(true, "spicy", `version ${cfg.spicy_version}, endpoint ${process.env.SLB_SPICY_API || "https://api.spicylyrics.org"}`);
  push(true, "lrclib", process.env.SLB_LRCLIB_API || "https://lrclib.net");

  if (live) {
    const sample = playing.sample;
    if (!sample || !sample.id) {
      push(false, "live", "nothing playing — start a track and run doctor --live again", true);
    } else {
      try {
        const bundle = await resolveLyrics({
          id: sample.id,
          title: sample.name,
          artist: sample.artists.join(", "),
          album: sample.album,
          durationMs: sample.durationMs,
          force: true,
        });
        const detail = `${bundle.provider}${bundle.source ? "/" + bundle.source : ""}${bundle.clientCache ? " (client cache)" : ""} ${bundle.normalized.lineCount} lines / ${bundle.normalized.wordCount} words`;
        push(bundle.provider === "spicy", "live", detail, true);
        if (bundle.spicyError) push(false, "spicy err", bundle.spicyError, true);
      } catch (error) {
        push(false, "live", error.message);
      }
    }
  }

  console.log(lines.join("\n"));
  if (!live) console.log("\nrun `node slb.js doctor --live` to fetch lyrics for the current track");
}

module.exports = { runDoctor };
