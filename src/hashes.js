"use strict";

// Persisted-query hashes rotate whenever Spotify ships a new web-player.
// Mine them from the local xpui files (or the public bundle as fallback)
// instead of hardcoding forever.

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { config, saveConfig } = require("./config");

const HASH_TTL_MS = 6 * 60 * 60 * 1000;
const PATTERN = /["']([A-Za-z][A-Za-z0-9]+)["']\s*,\s*["'](query|mutation)["']\s*,\s*["']([a-f0-9]{64})["']/g;

function mineFromText(text, into) {
  let match;
  while ((match = PATTERN.exec(text)) !== null) {
    into[match[1]] = match[3];
  }
  return into;
}

function walk(dir, into, depth = 0) {
  if (depth > 3) return into;
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return into;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walk(full, into, depth + 1);
    } else if (entry.isFile() && entry.name.endsWith(".js")) {
      try {
        mineFromText(fs.readFileSync(full, "utf8"), into);
      } catch {
        // Unreadable chunk: keep scanning.
      }
    }
  }
  return into;
}

function mineLocal() {
  const roots = [
    path.join(process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming"), "Spotify", "Apps", "xpui"),
  ];
  const found = {};
  for (const root of roots) walk(root, found);
  return found;
}

async function mineRemote() {
  const { httpText } = require("./http");
  const cfg = config();
  try {
    const html = await httpText("https://open.spotify.com/", {
      headers: { "User-Agent": cfg.ua, Accept: "text/html" },
      timeoutMs: 12000,
    });
    const scripts = [...String(html.text).matchAll(/<script[^>]+src="([^"]+)"/g)]
      .map((m) => m[1])
      .filter((src) => /web-player/.test(src));
    const found = {};
    for (const src of scripts) {
      const js = await httpText(src.startsWith("http") ? src : "https://open.spotify.com" + src, {
        headers: { "User-Agent": cfg.ua, Accept: "*/*" },
        timeoutMs: 15000,
      });
      mineFromText(String(js.text), found);
      if (found.searchDesktop && found.searchModalResults) break;
    }
    return found;
  } catch {
    return {};
  }
}

// Returns { searchDesktop, searchModalResults } as available.
async function discoverHashes({ force = false } = {}) {
  const cfg = config();
  const cached = cfg.search_hashes;
  if (!force && cached && Date.now() - cached.at < HASH_TTL_MS && cached.hashes) {
    return cached.hashes;
  }
  let hashes = mineLocal();
  if (!hashes.searchDesktop || !hashes.searchModalResults) {
    const remote = await mineRemote();
    hashes = { ...hashes, ...remote };
  }
  if (hashes.searchDesktop || hashes.searchModalResults) {
    saveConfig({
      search_hashes: { at: Date.now(), hashes },
      ...(hashes.searchDesktop ? { search_desktop_hash: hashes.searchDesktop } : {}),
      ...(hashes.searchModalResults ? { search_modal_hash: hashes.searchModalResults } : {}),
    });
  }
  return hashes;
}

module.exports = { discoverHashes, mineLocal, mineRemote };
